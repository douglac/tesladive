// SPDX-License-Identifier: GPL-3.0-only
import { clearPassword, limitMessage, passwordStep } from './access.js'
import { identity, commitment, establish } from './secure.js'
import { transient } from './reconnect.js'

const $ = (id) => document.getElementById(id)
const errors = {
  4001: 'This Mac is already in use.',
  4002: 'The Mac’s status changed. Check your list of computers.',
  4003: 'Sign in again with your email.',
  4005: 'Sharing was stopped on your Mac.',
  4012: 'Prepare Remote Unlock on your Mac before connecting.',
  4013: 'Too many connections. Wait five minutes and try again.',
}

// Mobile browsers only show a keyboard for a focused input. Forward user
// input to noVNC only while the macOS lock screen is visible.
function touchInput(rfb, keysym) {
  const field = $('loginKeys')
  const display = $('loginDisplay')
  // Focus within the same touch gesture so a mobile browser can open its
  // keyboard. A drag, multi-touch gesture or mouse click must not trigger it.
  let tap
  function down(event) {
    tap =
      event.isPrimary && event.pointerType === 'touch' && event.target.tagName === 'CANVAS'
        ? { id: event.pointerId, x: event.clientX, y: event.clientY }
        : undefined
  }
  function up(event) {
    const start = tap
    tap = undefined
    if (
      !start ||
      start.id !== event.pointerId ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10
    )
      return
    field.focus({ preventScroll: true })
  }
  display.addEventListener('pointerdown', down, true)
  display.addEventListener('pointerup', up, true)
  const label = field.placeholder
  let count = 0
  // Keep only the length for visual feedback. The field stays empty after
  // each input, including paste, so nothing can be submitted or replayed.
  function feedback(length) {
    count = Math.max(0, length)
    field.placeholder = count ? '•'.repeat(Math.min(12, count)) : label
  }
  function back() {
    rfb.sendKey(0xff08, 'Backspace')
    feedback(count - 1)
  }
  function enter(event) {
    event.preventDefault()
    rfb.sendKey(0xff0d, 'Enter')
    feedback(0)
  }
  const viewport = window.visualViewport
  function fit() {
    if (viewport) document.body.style.height = Math.round(viewport.height) + 'px'
  }
  fit()
  viewport?.addEventListener('resize', fit)
  field.onbeforeinput = (event) => {
    if (event.isComposing) return
    if (event.inputType === 'deleteContentBackward') {
      event.preventDefault()
      back()
    }
  }
  field.oninput = (event) => {
    if (event.isComposing) return
    const typed = field.value
    field.value = ''
    for (const c of typed) {
      rfb.sendKey(keysym.lookup(c.codePointAt(0)), 'Unidentified')
      count++
    }
    feedback(count)
  }
  field.onkeydown = (event) => {
    if (event.isComposing) return
    if (event.key === 'Backspace') {
      event.preventDefault()
      back()
    }
  }
  $('loginTools').onsubmit = enter
  $('loginErase').onclick = back
  return () => {
    display.removeEventListener('pointerdown', down, true)
    display.removeEventListener('pointerup', up, true)
    viewport?.removeEventListener('resize', fit)
    document.body.style.removeProperty('height')
    field.value = ''
    field.blur()
    feedback(0)
    field.onkeydown = field.onbeforeinput = field.oninput = null
    $('loginTools').onsubmit = $('loginErase').onclick = null
  }
}

export function unlock({ stage, id, view, connected, fail, lost }) {
  let channel, digest, pair, keys, rfb, wire, detach
  let delivered = 0
  let closed = false
  let incoming = Promise.resolve(),
    outgoing = Promise.resolve()
  const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/link')
  socket.binaryType = 'arraybuffer'
  const opening = setTimeout(() => {
    if (!closed && !channel) lost()
  }, 10000)
  const area = $('loginDisplay')
  const abandon = () => fail('Unable to open Mac sign-in. Check your connection and browser.')
  const hide = () => {
    if (document.hidden) fail('Sign-in was canceled when you left the page.')
  }
  document.addEventListener('visibilitychange', hide)
  function close(handoff = false) {
    if (closed) return
    closed = true
    clearPassword()
    clearTimeout(opening)
    document.removeEventListener('visibilitychange', hide)
    socket.onmessage = socket.onclose = socket.onopen = null
    if (!handoff) socket.close()
    detach?.()
    rfb?.disconnect()
    area.replaceChildren()
    $('loginScreen').hidden = true
    $('setup').hidden = false
    document.body.classList.remove('signing-in')
    keys = pair = rfb = undefined
  }
  function send(data) {
    // noVNC reuses its send buffer as soon as send returns.
    const bytes = new Uint8Array(data)
    outgoing = outgoing
      .then(async () => {
        if (closed) return
        const packet = await keys.seal(bytes)
        if (!closed) socket.send(packet)
      })
      .catch(() => {
        if (!closed) abandon()
      })
  }
  async function start() {
    const modules = await Promise.all([
      import('/novnc/core/rfb.js'),
      import('/novnc/core/input/keysymdef.js'),
    ]).catch(() => null)
    if (closed) return
    if (!modules) return lost()
    const [{ default: RFB }, { default: keysym }] = modules
    wire = {
      readyState: 'open',
      protocol: '',
      binaryType: 'arraybuffer',
      onmessage: null,
      onerror: null,
      onopen: null,
      onclose: null,
      send,
      close() {
        if (this.readyState === 'closed') return
        this.readyState = 'closed'
        queueMicrotask(() => this.onclose?.({ code: 1000, reason: '' }))
      },
    }
    // The Mac has already negotiated RFB 3.8, authenticated with Apple
    // and requested a shared connection. The encrypted stream starts at
    // ServerInit. This is the only noVNC 1.7 adapter for that boundary.
    class PreparedDisplay extends RFB {
      _negotiateProtocolVersion() {
        this._rfbVersion = 3.8
        this._rfbInitState = 'ServerInitialisation'
        return true
      }
    }
    rfb = new PreparedDisplay(area, wire, { shared: true })
    rfb.scaleViewport = true
    rfb.addEventListener('disconnect', () => {
      if (!closed) abandon()
    })
    rfb.addEventListener('credentialsrequired', abandon)
    rfb.addEventListener('connect', () => {
      if (closed) return
      $('setup').hidden = true
      $('loginScreen').hidden = false
      document.body.classList.add('signing-in')
      $('state').textContent = 'Connected to Mac'
      detach = touchInput(rfb, keysym)
    })
    send(Uint8Array.of(2))
  }
  async function receive(data) {
    if (!channel) {
      const message = JSON.parse(data)
      if (message.type !== 'requested' || !/^[-\w]{43}$/.test(message.channel)) throw Error()
      channel = message.channel
      clearTimeout(opening)
      return
    }
    if (!digest && passwordStep(data, channel, socket, stage, true)) return
    if (!digest) {
      if (typeof data !== 'string' || !/^[a-f0-9]{64}$/.test(data)) throw Error()
      digest = data
      pair = await identity()
      if (!closed) socket.send(pair.bytes)
      return
    }
    if (!(data instanceof ArrayBuffer)) throw Error()
    const bytes = new Uint8Array(data)
    if (!keys) {
      if ((await commitment(bytes)) !== digest) throw Error()
      keys = await establish(pair, bytes, false, 'login/' + channel)
      pair = undefined
      if (!closed) await start()
      return
    }
    const chunk = await keys.open(bytes)
    if (closed) return
    if (
      !delivered &&
      !detach &&
      (chunk.length !== 24 || new DataView(chunk.buffer).getUint32(20) !== 0)
    )
      throw Error()
    wire.onmessage({ data: chunk.buffer })
    delivered += chunk.length
    while (delivered >= 131072) {
      delivered -= 131072
      send(Uint8Array.of(0))
    }
  }
  socket.onopen = () => socket.send(JSON.stringify({ id, unlock: true, view }))
  socket.onmessage = (event) => {
    if (event.data === 'unlocked') {
      if (closed || !detach || document.hidden || socket.readyState !== WebSocket.OPEN)
        return abandon()
      close(true)
      return connected(socket)
    }
    incoming = incoming
      .then(() => {
        if (!closed) return receive(event.data)
      })
      .catch(() => {
        if (!closed) abandon()
      })
  }
  socket.onclose = ({ code }) => {
    if (!closed && code === 4016) return fail('The password request expired. Connect again.')
    if (!closed && code === 4015) return fail(limitMessage)
    if (closed) return
    close()
    if (transient(code)) return lost()
    fail(
      errors[code] || 'Mac sign-in ended. Return to your list of computers to check availability.'
    )
  }
  return () => close()
}
