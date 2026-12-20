// SPDX-License-Identifier: GPL-3.0-only
import { clearPassword, limitMessage, passwordStep } from './access.js'
import { api, login, linkComputer } from './login.js'
import { identity, commitment, establish } from './secure.js'
import { sound } from './audio.js'
import { display } from './media.js'
import { negotiate, retryDirect } from './direct.js'
import { clickReceiver, viewerClicks } from './clicks.js'
import { typingHost, viewerKeyboard } from './typing.js'
import { interrupted, recovery, transient } from './reconnect.js'

const $ = (id) => document.getElementById(id)
const { role } = document.documentElement.dataset
const host = role === 'mac'
const site = location.origin
const text = new TextEncoder(),
  decoder = new TextDecoder()
const bridge = host && window.webkit?.messageHandlers?.dive
const native = (action, data = '') => bridge.postMessage({ action, data })
let voice = false,
  voiceTimer
let closeLogin,
  target,
  relay = false,
  allowRelay = false,
  lan
let auto = false,
  extendedWait = false,
  fallbackKeys,
  switching = false,
  directOpen = false
let generation = 0,
  reconnecting = false
let phase = 'idle',
  socket,
  keys,
  me,
  channel,
  rtc,
  timer,
  deadline
let lastContact,
  heartbeat,
  request = 0,
  lastFrame = 0,
  lastDrawn = 0,
  nextPull
const pending = new Map()
// Only accelerate direct streams when the Mac advertises the faster cadence.
let fastFrames = false,
  previousJPEG,
  lastFull = 0
const period = () => (fastFrames && !relay ? 67 : 84)
let pullLimit = 2,
  baseline,
  retryWindowAt = 0
let incoming = Promise.resolve(),
  outgoing = Promise.resolve()
let count = 0,
  sample,
  elapsed = [],
  unread = 0
const active = () => phase === 'live'
const ended = () => phase === 'ended'
const audio = host ? null : sound({ send, control, active })
const keyboard = host ? null : viewerKeyboard(control, active, () => lastDrawn)
const pointer = host
  ? null
  : viewerClicks(
      (msg) => {
        if (msg.type === 'click') keyboard.prepare(msg.id)
        else keyboard.close()
        control(msg)
      },
      () => lastDrawn
    )
let clicks,
  clickPolicy,
  typing,
  displayState,
  displayPending = false
let lastDesktopCheck = -Infinity
let desktopState
async function syncDesktops(session) {
  const now = performance.now()
  if (!session || now - lastDesktopCheck < 300) return
  lastDesktopCheck = now
  try {
    const visible = (await native('desktopsVisible')) === true
    if (session !== clicks || !active() || now !== lastDesktopCheck) return
    if (visible !== desktopState) {
      desktopState = visible
      control({ type: 'heartbeat', desktopsVisible: visible })
    }
  } catch {
    // A failed system UI query must never interrupt streaming.
  }
}
const retry = recovery({
  async lookup(signal) {
    const id = target.id
    const { devices } = await api('/api/me', {}, false, signal)
    return devices.find((device) => device.id === id)?.status ?? 'unlinked'
  },
  ready: () => connect(target.id).catch(lost),
  waiting(status) {
    const hints = {
      offline: 'Waiting for your Mac to come online.',
      busy: 'Waiting for your Mac to become available.',
      locked: 'Unlock your Mac to resume sharing.',
      unlockable: 'Your Mac locked. Connect to the lock screen.',
      permission: 'Allow Screen Recording on your Mac to resume sharing.',
    }
    $('hint').textContent =
      hints[status] || 'Waiting for the network. We’ll keep trying automatically.'
    $('resumeLogin').hidden = status !== 'unlockable'
  },
  denied(status) {
    if (status === 'login') return signedOut()
    finish('This computer is no longer linked to your account.', 'Mac unlinked')
  },
})
function mute() {
  clearTimeout(voiceTimer)
  if (voice) native('mute').catch(() => {})
  voice = false
  if (host) $('route').textContent = 'Viewer microphone off'
}
function watchVoice() {
  clearTimeout(voiceTimer)
  voiceTimer = setTimeout(() => {
    mute()
    if (active()) control({ type: 'muted' })
  }, 3000)
}
function decode64(value) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value)
  const raw = atob(value)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}
if (bridge) {
  window.diveAudio = (block) => {
    if (!active() || rtc.buffered() > 262144) return
    const bytes = decode64(block)
    const packet = new Uint8Array(1 + bytes.length)
    packet[0] = 2
    packet.set(bytes, 1)
    send(packet)
  }
  window.diveStopped = (timeout) => (timeout === true ? lost() : finish())
  window.diveMuted = () => {
    mute()
    if (active()) control({ type: 'muted' })
  }
}
const fail = () => finish('Could not verify the stream. Start a new connection.', 'Stream error')
const signedOut = () => finish('Sign in again with your email.', 'Signed out')

function stage(name, status, title, hint, seconds) {
  phase = name
  const resuming = reconnecting && name !== 'live' && name !== 'unlocking'
  document.body.classList.toggle('reconnecting', resuming)
  $('state').textContent = resuming ? 'Reconnecting' : status
  $('heading').textContent = resuming ? 'Reconnecting…' : title
  $('hint').textContent = hint
  for (const id of [
    'login',
    'verify',
    'dashboard',
    'enrollment',
    'notice',
    'retry',
    'endLogout',
    'resumeLogin',
  ])
    $(id).hidden = true
  $('remaining').textContent = ''
  deadline = Infinity
  clearInterval(timer)
  if (seconds) {
    deadline = Date.now() + seconds * 1000
    function tick() {
      const left = Math.ceil((deadline - Date.now()) / 1000)
      if (left <= 0) {
        if (name === 'auth' && !relay) return directFailed('timeout')
        if (name === 'unlocking' || !$('accessForm').hidden)
          return finish('This request expired. Try connecting again.')
        return lost()
      }
      if (
        name === 'auth' &&
        !host &&
        extendedWait &&
        seconds === 60 &&
        left <= 30 &&
        !switching &&
        !directOpen &&
        !$('useRelay')
      ) {
        const button = document.createElement('button')
        button.id = 'useRelay'
        button.type = 'button'
        button.className = 'primary'
        button.textContent = 'Connect via Relay'
        button.onclick = () => {
          if (!button.isConnected || phase !== 'auth' || switching || directOpen || relay) return
          directFailed('manual')
        }
        $('hint').replaceChildren(button)
      }
      if (resuming) return
      $('remaining').textContent = 'Time remaining · ' + left + ' s'
      if (name === 'unlocking') $('loginTime').textContent = left + ' s'
    }
    tick()
    timer = setInterval(tick, 500)
  }
}
// Never replay commands or frames from a previous connection. Async work
// (including image decoding) is scoped to the generation that started it.
function release(code) {
  generation++
  upgrade?.close()
  upgrade = undefined
  candidates.clear()
  if (!reconnecting) lastFailure = ''
  if ($('rtcDetails')) $('rtcDetails').textContent = ''
  fallbackKeys = undefined
  auto = extendedWait = switching = directOpen = false
  clearPassword()
  closeLogin?.()
  closeLogin = undefined
  clearInterval(heartbeat)
  clearTimeout(nextPull)
  nextPull = undefined
  pending.clear()
  previousJPEG = undefined
  fastFrames = false
  lastFull = 0
  pullLimit = 2
  baseline = undefined
  retryWindowAt = 0
  request = lastFrame = lastDrawn = count = unread = 0
  elapsed = []
  incoming = outgoing = Promise.resolve()
  pointer?.close()
  displayPending = false
  displayState = undefined
  if ($('singleDisplay')) $('singleDisplay').hidden = true
  keyboard?.close(false)
  typing?.dismiss()
  typing = undefined
  clicks = undefined
  desktopState = undefined
  lastDesktopCheck = -Infinity
  if (ended()) audio?.close()
  else audio?.interrupt()
  mute()
  if (bridge) native('stop').catch(() => {})
  rtc?.close()
  if (socket) {
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close(code)
  }
  socket = rtc = keys = me = channel = undefined
  $('image').width = 1
  $('messages').replaceChildren()
  $('message').value = $('code').value = ''
  $('stats').textContent = ''
  $('toggle').setAttribute('aria-expanded', 'false')
  $('toggle').querySelector('span').textContent = 'Chat'
  $('dock').classList.remove('unread')
  $('setup').hidden = false
  $('live').hidden = true
  $('state').after($('stop'))
  clearTimeout(foldTimer)
}
function finish(
  reason = 'You can return to your list of computers.',
  title = 'Session ended',
  code = 1000
) {
  if (ended()) return
  retry.reset()
  target = undefined
  reconnecting = false
  stage('ended', 'Disconnected', title, reason)
  release(code)
  $('endLogout').hidden = role !== 'car'
  $('retry').hidden = false
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  $('stop').hidden = true
  document.body.className = 'disconnected'
  document.title = 'Tesla Dive'
}
function lost() {
  if (ended() || phase === 'reconnecting') return
  // The Mac releases capture immediately. Its menu starts a new host only
  // after the server authorizes another request from the viewer.
  if (host) return finish('Waiting for the viewer to reconnect.', 'Sharing paused', interrupted)
  if (!target) return fail()
  reconnecting = true
  stage('reconnecting', '', '', 'Waiting for the network. We’ll keep trying automatically.')
  release(interrupted)
  document.body.className = 'reconnecting'
  document.title = 'Reconnecting… · Tesla Dive'
  $('stop').hidden = false
  $('stop').title = $('stop').querySelector('span').textContent = 'Cancel'
  retry.start()
}
async function connect(id, loginSocket) {
  if (phase !== 'idle' && phase !== 'reconnecting') return
  $('stop').hidden = false
  $('stop').querySelector('span').textContent = 'Cancel'
  stage('connecting', 'Connecting', 'Opening connection…', 'Please wait.', 10)
  const hello = { p2p: 1 }
  if (host) {
    const request = await api('/capture', {}, true)
    lan = request.lan
    auto = request.auto === true
    if (auto) hello.auto = true
    relay = request.relay === true
    channel = request.channel
    hello.token = request.token
    me = await identity()
    hello.commit = await commitment(me.bytes)
  } else {
    relay = target.relay === true
    allowRelay = false
    if (!relay) hello.auto = true
    hello.id = id
    hello.view = target.view
    try {
      const browser = localStorage.getItem('dive:vehicle-browser')
      if (browser?.length === 36) hello.browser = browser
    } catch {}
  }
  if (hello.auto) hello.wait60 = true
  if (relay) hello.relay = true
  if (ended()) return
  socket = loginSocket || new WebSocket(site.replace(/^http/, 'ws') + (host ? '/host' : '/link'))
  const attempt = generation
  socket.binaryType = 'arraybuffer'
  if (!loginSocket)
    socket.onopen = () => {
      if (attempt === generation) socket.send(JSON.stringify(hello))
    }
  socket.onclose = (event) => {
    if (attempt !== generation || ended()) return
    if (!host && (transient(event.code) || (reconnecting && [4001, 4002].includes(event.code))))
      return lost()
    if (event.code === 4005) return finish('Sharing was stopped on your Mac.')
    if (event.code === 4018 && phase === 'auth' && !relay) return directFailed()
    if (event.code === 4017 && relay)
      return finish(
        'Update Tesla Dive on your Mac to 0.2.9 or later and try again.',
        'Encrypted Relay unavailable'
      )
    if (event.code === 4017)
      return finish(
        'Install Tesla Dive 0.2.8 or later and unlock your Mac. Reload this page to retry.',
        'Direct connection required'
      )
    if (event.code === 4016)
      return finish('Connect again to enter the computer password.', 'Request expired')
    if (event.code === 4015) return finish(limitMessage, 'Try again later')
    if (event.code === 4001)
      return finish('Someone is already connected to this Mac.', 'Mac in use')
    if (event.code === 4002)
      return finish('Make sure Dive is running and your Mac is unlocked.', 'Mac unavailable')
    if (event.code === 4003) return signedOut()
    if (phase === 'connecting')
      return finish('Go back and check your connection and account.', 'Unable to connect')
    if (phase === 'requested')
      return finish('Make sure Dive is running and your Mac is unlocked.', 'Mac unavailable')
    finish()
  }
  socket.onmessage = (e) => {
    if (attempt === generation) enqueue(() => receive(e.data, attempt))
  }
  if (loginSocket) socket.send('stream')
}
function enqueue(task) {
  const attempt = generation
  incoming = incoming
    .then(() => {
      if (attempt === generation && !ended()) return task()
    })
    .catch(() => {
      if (attempt === generation) fail()
    })
}
async function receive(data, attempt) {
  if (!active() && Date.now() >= deadline && phase !== 'auth') return lost()
  if (host && phase === 'connecting' && data === 'joined') {
    return stage('exchange', 'Connecting', 'Checking connection…', '', 10)
  }
  if (!host && phase === 'connecting' && typeof data === 'string') {
    const msg = JSON.parse(data)
    if (msg.type !== 'requested' || !/^[a-zA-Z0-9_-]{43}$/.test(msg.channel)) throw Error()
    if ((msg.relay === true) !== relay) throw Error()
    allowRelay = msg.allowRelay === true
    channel = msg.channel
    vehicleChannel = msg.channel
    return stage('requested', 'Connecting', 'Connecting to Mac…', 'Waiting for the Mac app.', 15)
  }
  if (!host && phase === 'requested' && typeof data === 'string' && data.startsWith('{'))
    reconnecting = false
  if (
    !host &&
    phase === 'requested' &&
    (data === 'auto' || data === 'auto60') &&
    allowRelay &&
    !relay
  ) {
    extendedWait = data === 'auto60'
    auto = true
    return
  }
  if (!host && phase === 'requested' && passwordStep(data, channel, socket, stage)) return
  if (!host && phase === 'requested' && typeof data === 'string' && /^[a-f0-9]{64}$/.test(data)) {
    stage('exchange', 'Connecting', 'Checking connection…', '', 10)
    const identityKey = await identity()
    if (attempt !== generation) return
    me = identityKey
    me.commit = data
    return socket.send(me.bytes)
  }
  if (!(data instanceof ArrayBuffer)) throw Error()
  const bytes = new Uint8Array(data)
  if (phase === 'exchange') {
    if (host) socket.send(me.bytes)
    else {
      const digest = await commitment(bytes)
      if (attempt !== generation) return
      if (digest !== me.commit) throw Error()
    }
    const session = await establish(me, bytes, host, (relay ? 'relay/' : 'p2p/') + channel)
    if (attempt !== generation) return
    const backup = auto ? await establish(me, bytes, host, 'relay/' + channel) : undefined
    if (attempt !== generation) return
    fallbackKeys = backup
    keys = session
    me = undefined
    if (!host) channel = undefined
    if (relay) return setupRelay()
    stage(
      'auth',
      'Connecting',
      'Opening a direct connection…',
      'Checking WebRTC connectivity.',
      // The Mac waits beyond the viewer deadline for the relay handshake.
      host ? (auto ? 70 : 20) : extendedWait ? 60 : allowRelay ? 16 : 20
    )
    return setupRTC()
  }
  if (relay) return receiveStream(bytes, attempt)
  if (bytes.length > 32768) throw Error()
  const signal = await keys.openSignal(bytes)
  if (attempt !== generation) return
  const msg = JSON.parse(decoder.decode(signal))
  if (msg.relay === true) {
    // Ordered signaling makes this acknowledgment the final ICE-key packet.
    if (!fallbackKeys || phase !== 'auth' || directOpen || (!host && !switching)) throw Error()
    if (host) {
      switching = true
      rtc?.close()
      await sendSwitch()
      if (attempt !== generation) return
    }
    keys = fallbackKeys
    fallbackKeys = undefined
    relay = true
    if (!host) target.relay = true
    return setupRelay()
  }
  if (msg.unavailable === true && !host && auto) {
    if (!directOpen && !switching && phase === 'auth') directFailed('peer-failed')
    return
  }
  if (!switching && !relay) rtc?.receive(msg)
}

async function receiveStream(bytes, attempt) {
  if (!active() && Date.now() >= deadline)
    return phase === 'auth' && !relay ? directFailed() : lost()
  const plain = await keys.open(bytes)
  if (attempt !== generation) return
  lastContact = Date.now()
  if (plain[0] === 1) return frame(plain)
  if (plain[0] === 2 || plain[0] === 3) {
    if (!active() || plain.length < 3 || plain.length > 16385 || plain.length % 2 !== 1)
      throw Error()
    if (!host && plain[0] === 2) return audio.play(plain)
    if (!host || plain[0] !== 3 || plain.length > 2049) throw Error()
    if (!voice) return
    watchVoice()
    if (!(await native('pcm', btoa(String.fromCharCode(...plain.subarray(1)))))) {
      mute()
      control({ type: 'muted' })
    }
    return
  }
  if (plain[0] !== 0 || plain.length > 32768) throw Error()
  const msg = JSON.parse(decoder.decode(plain.subarray(1)))
  if (host && phase === 'auth' && msg.type === 'open') {
    directOpen = !relay
    fallbackKeys = undefined
    return startCapture(msg.clicks === true, msg.typing === true)
  }
  if (!host && phase === 'auth' && msg.type === 'unavailable') {
    return finish(
      msg.permission
        ? 'On your Mac, select Dive → Allow Screen Recording. Then reconnect.'
        : 'Make sure your Mac is unlocked and the display is available.',
      'Screen unavailable'
    )
  }
  if (!host && phase === 'auth' && msg.type === 'live') {
    live()
    fastFrames = msg.fastFrames === true
    report(relay ? 'relay' : 'direct')
    if (relay && msg.retryP2P === true) enableRetry()
    pointer.policy(msg.clicks, msg.gestures === true, msg.desktops === true)
    showDisplay(msg.display)
    pull()
    return
  }
  if (!active()) throw Error()
  switch (msg.type) {
    case 'upgrade':
      if (relay) upgrade?.receive(msg)
      return
    case 'singleDisplay': {
      if (!host || typeof msg.enabled !== 'boolean') throw Error()
      typing?.dismiss()
      const result = await native('singleDisplay', msg.enabled ? 'on' : 'off')
      if (attempt !== generation || !active()) return
      previousJPEG = undefined
      // Frames from the old geometry must never authorize input.
      if (clicks) clicks = clickReceiver(native)
      const display = await native('displayStatus')
      if (attempt === generation && active())
        control({ type: 'displayChanged', display, failed: result === 'unavailable' })
      return
    }
    case 'displayChanged':
      if (host || !displayPending) throw Error()
      displayPending = false
      lastDrawn = 0
      showDisplay(msg.display)
      pointer.notice(
        msg.failed
          ? 'Could not switch displays. Check Display settings on your Mac.'
          : msg.display === 'on'
            ? 'One desktop mirrored on all displays.'
            : 'Original display layout restored.'
      )
      return
    case 'heartbeat':
      if (!host && typeof msg.desktopsVisible === 'boolean')
        pointer.desktopsVisible(msg.desktopsVisible)
      typing?.check()
      if (host && clicks) {
        const next = await native('clickStatus')
        if (active() && next !== clickPolicy) {
          clickPolicy = next
          control({ type: 'clickPolicy', value: next })
        }
      }
      return
    case 'missionControl':
    case 'scroll':
    case 'drag':
    case 'click': {
      if (!host || !clicks) throw Error()
      typing?.dismiss()
      const status = await clicks.receive(msg)
      if (['off', 'permission', 'display'].includes(status)) clickPolicy = status
      if (active()) control({ type: 'clickResult', id: msg.id, status })
      if (active() && msg.type === 'click' && status === 'sent') typing?.detect(msg.id)
      return
    }
    case 'field':
      if (host) throw Error()
      return keyboard.field(msg.id, msg.open === true)
    case 'edit':
      if (!host || !typing) throw Error()
      return typing.edit(msg, clicks.recent(msg.frame))
    case 'dismissInput':
      if (!host || !typing) throw Error()
      return typing.dismiss(msg.id)
    case 'clickResult':
      if (host) throw Error()
      return pointer.result(msg.id, msg.status)
    case 'clickPolicy':
      if (host) throw Error()
      keyboard.close()
      return pointer.policy(msg.value)
    case 'voice':
      if (!host || !Number.isSafeInteger(msg.turn)) throw Error()
      mute()
      voice = await native('voice')
      if (voice) {
        watchVoice()
        $('route').textContent = 'Viewer microphone → BlackHole 2ch'
      }
      return control({ type: 'voiceReady', ok: voice, turn: msg.turn })
    case 'voiceReady':
      if (host) throw Error()
      return audio.ready(msg)
    case 'mute':
      if (!host) throw Error()
      return mute()
    case 'muted':
      if (host) throw Error()
      return audio.stopMic('Voice streaming stopped. Check your Mac’s audio input.')
    case 'chat':
      return bubble(msg.body, false)
    case 'pull':
      if (!host || !Number.isSafeInteger(msg.id) || msg.id <= request || msg.id > 0xffffffff)
        throw Error()
      request = msg.id
      return sendFrame(msg)
    default:
      throw Error()
  }
}
// In direct mode only SDP and ICE use the hub. Separate keys and counters allow ICE to
// arrive after the first direct packet without reordering stream messages.
function sendSwitch() {
  signal({ relay: true })
  return outgoing
}
function signal(body) {
  const attempt = generation
  outgoing = outgoing
    .then(async () => {
      if (attempt !== generation) return
      const packet = await keys.sealSignal(text.encode(JSON.stringify(body)))
      if (attempt === generation && phase === 'auth') socket.send(packet)
    })
    .catch(() => {
      if (attempt === generation) fail()
    })
}
function send(data) {
  // Preserve the route of every queued packet, including the final relay marker.
  const route = rtc
  const attempt = generation
  outgoing = outgoing
    .then(async () => {
      if (attempt !== generation || !keys) return
      const packet = await keys.seal(data)
      if (attempt === generation) route?.send(packet)
    })
    .catch(() => {
      if (attempt === generation) fail()
    })
}
function control(msg) {
  const json = text.encode(JSON.stringify(msg))
  const plain = new Uint8Array(json.length + 1)
  plain.set(json, 1)
  send(plain)
}

async function startCapture(supportsClicks, supportsTyping) {
  const result = await native('start', channel)
  channel = undefined
  if (ended()) return native('stop')
  if (result !== 'ready') {
    control({ type: 'unavailable', permission: result === 'permission' })
    await outgoing
    return finish('Check screen recording permission and make sure your Mac is unlocked.')
  }
  if (supportsClicks) {
    clickPolicy = await native('clickStatus')
    if (ended()) return
    clicks = clickReceiver(native)
    if (supportsTyping) typing = typingHost(native, control)
  }
  const display = await native('displayStatus')
  if (ended()) return
  socket.send(switching ? 'liveRelay' : 'live')
  live()
  if (relay) enableRetry()
  control({
    type: 'live',
    fastFrames: true,
    retryP2P: relay && !!upgrade,
    clicks: clickPolicy,
    gestures: true,
    display,
    desktops: !!clicks,
  })
}
let vehicleChannel
async function vehicleRequests(attempt, session) {
  const valid = () => active() && generation === attempt && session === vehicleChannel
  while (valid()) {
    try {
      const job = await api('/api/vehicle', { action: 'pending', channel: session })
      if (!valid()) return
      if (job.id) {
        const allow = confirm(
          'Set both climate zones in ' + job.vehicle + ' to ' + job.degrees + ' °C?'
        )
        if (valid())
          await api('/api/vehicle', { action: 'answer', channel: session, id: job.id, allow })
      }
    } catch (e) {
      if (['disabled', 'login', 'session'].includes(e.message)) return
    }
    await new Promise((done) => setTimeout(done, 3000))
  }
}
function live() {
  stage('live', host ? 'Sharing' : 'Live', '', '')
  try {
    if (!host && vehicleChannel && localStorage.getItem('dive:vehicle-browser'))
      void vehicleRequests(generation, vehicleChannel)
  } catch {}
  $('speaker').hidden = $('mic').hidden = host
  $('image').hidden = $('zoom').hidden = host
  $('streamInfo').hidden = !host
  document.body.className = 'busy streaming'
  document.title = '● ' + $('state').textContent + ' · Tesla Dive'
  $('setup').hidden = true
  $('live').hidden = false
  $('stop').querySelector('span').textContent = 'End session'
  if (!host) {
    $('chat').hidden = true
    document.body.classList.add('viewer')
    $('dock').insertBefore($('stop'), $('fold'))
    $('stop').title = 'End session'
    $('full').hidden = !document.fullscreenEnabled
    controls(true)
  }
  $('chat').hidden = !host
  $('toggle').hidden = host
  $('hide').hidden = host && innerWidth > 760
  sample = performance.now()
  lastContact = Date.now()
  heartbeat = setInterval(() => {
    if (
      Date.now() - lastContact > 15000 ||
      (!host && pending.size && performance.now() - pending.values().next().value > 12000)
    )
      return lost()
    control({ type: 'heartbeat' })
  }, 3000)
}

function setupRelay() {
  stage('auth', 'Connecting', 'Opening encrypted Relay…', 'Waiting for your Mac.', 10)
  rtc = { buffered: () => socket.bufferedAmount, send: (packet) => socket.send(packet), close() {} }
  if (!host) control({ type: 'open', clicks: true, typing: true })
}
let upgrade,
  lastFailure = ''
const candidates = new Set()
function report(event, label) {
  if (host) return
  if (event === 'candidate') {
    if (candidates.has(label)) return
    candidates.add(label)
  } else {
    if (!['direct', 'relay', 'recovered'].includes(event)) lastFailure = event
    try {
      const key = 'dive:rtc:' + event
      localStorage.setItem(key, String((Number(localStorage.getItem(key)) || 0) + 1))
    } catch {}
  }
  const details = $('rtcDetails')
  if (!details) return
  const count = (name) => Number(localStorage.getItem('dive:rtc:' + name)) || 0
  let summary = ''
  try {
    summary =
      'Direct ' +
      count('direct') +
      ' · Relay ' +
      count('relay') +
      ' · Recovered ' +
      count('recovered')
  } catch {}
  details.textContent = [
    lastFailure && 'Last issue: ' + lastFailure,
    [...candidates].join(' · '),
    summary,
  ]
    .filter(Boolean)
    .join('\n')
}
function enableRetry() {
  if (typeof RTCPeerConnection !== 'function') return
  const attempt = generation
  upgrade = retryDirect({
    host,
    control,
    lan,
    stun: document.documentElement.dataset.stun,
    packet: (bytes) => enqueue(() => receiveStream(bytes, attempt)),
    switchTo: (peer) => {
      rtc = peer
    },
    complete: () => {
      relay = false
      switching = false
      directOpen = true
      if (!host) target.relay = false
      report('recovered')
    },
    disconnected: lost,
    report,
  })
}
function directFailed(reason = 'failed') {
  if (!switching && reason !== 'manual') report(reason)
  if (
    !directOpen &&
    fallbackKeys &&
    !switching &&
    socket.readyState === WebSocket.OPEN &&
    (!host || Date.now() < deadline)
  ) {
    rtc?.close()
    rtc = undefined
    if (host) {
      signal({ unavailable: true })
      return
    }
    switching = true
    stage('auth', 'Connecting', 'Opening encrypted Relay…', 'Waiting for your Mac.', 10)
    sendSwitch()
    return
  }
  // Older relay-capable Macs require a fresh authorized session.
  if (!host && allowRelay && target && !relay) {
    target.relay = true
    return lost()
  }
  finish(
    'Try another Wi-Fi network. No relay was used.',
    'Direct connection unavailable',
    host ? 4018 : 1000
  )
}
function setupRTC() {
  const attempt = generation
  const failed = (reason) => {
    if (attempt !== generation) return
    if (active()) {
      if (host) return lost()
      // A direct close can beat the hub's End Session or revocation code.
      // Stop all peer I/O now, but let that code take priority over retry.
      if (!rtc) return
      rtc.close()
      rtc = undefined
      audio.interrupt()
      clearInterval(heartbeat)
      setTimeout(() => {
        if (attempt === generation) lost()
      }, 500)
      return
    }
    directFailed(reason)
  }
  try {
    rtc = negotiate(
      host,
      (body) => {
        if (attempt === generation && phase === 'auth' && !switching) signal(body)
      },
      (bytes) => {
        if (attempt === generation) enqueue(() => receiveStream(bytes, attempt))
      },
      () => {
        if (attempt !== generation || switching) return
        if (!host) {
          stage('auth', 'Connecting', 'Starting encrypted stream…', 'Waiting for your Mac.', 10)
          directOpen = true
          fallbackKeys = undefined
          control({ type: 'open', clicks: true, typing: true })
        }
      },
      failed,
      document.documentElement.dataset.stun,
      lan,
      report
    )
  } catch {
    failed('unavailable')
  }
}
// Probe one extra slot per sample on long direct paths. If extra requests
// only queue behind a slow uplink, back off instead of chasing the higher RTT.
function tunePulls(now, fps, ms) {
  if (relay || host || !ms) return
  if (pullLimit > 2 && (ms > baseline.ms + 55 || fps < baseline.fps * 1.08)) {
    pullLimit--
    retryWindowAt = now + 10000
    baseline = pullLimit > 2 ? baseline.previous : undefined
    return
  }
  const interval = period()
  if (
    now < retryWindowAt ||
    pullLimit >= (fastFrames ? 5 : 4) ||
    fps >= 930 / interval ||
    ms <= pullLimit * interval
  )
    return
  baseline = { fps, ms, previous: baseline }
  pullLimit++
}
function pull() {
  if (!active() || !rtc || pending.size >= pullLimit || nextPull) return
  const id = ++request
  pending.set(id, performance.now())
  control({ type: 'pull', id, fastFrames })
  nextPull = setTimeout(() => {
    nextPull = undefined
    pull()
  }, period())
}
async function sendFrame({ id, fastFrames: supported }) {
  const attempt = generation
  fastFrames = supported === true
  const delay = period() - (performance.now() - lastFrame)
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
  if (attempt !== generation || !active()) return
  lastFrame = performance.now()
  void syncDesktops(clicks)
  const source = await native('frame')
  if (attempt !== generation || !active()) return
  if (!source) throw Error()
  // Reliable, ordered stream. A header-only frame reuses the last exact JPEG.
  // Periodic full refreshes also recover a discarded canvas after backgrounding.
  const repeat = fastFrames && source === previousJPEG && lastFrame - lastFull < 2000
  const jpeg = repeat ? new Uint8Array(0) : decode64(source)
  if ((!repeat && !jpeg.length) || jpeg.length > 500000) throw Error()
  if (!repeat) {
    previousJPEG = source
    lastFull = lastFrame
  }
  const plain = new Uint8Array(5 + jpeg.length)
  plain[0] = 1
  new DataView(plain.buffer).setUint32(1, id)
  plain.set(jpeg, 5)
  clicks?.frame(id)
  send(plain)
  stats()
}
async function frame(bytes) {
  if (host || !active() || bytes[0] !== 1 || bytes.length < 5) throw Error()
  const id = new DataView(bytes.buffer).getUint32(1)
  const started = pending.get(id)
  if (!pending.delete(id)) return
  if (id <= lastDrawn) return pull()
  const attempt = generation
  const current = () => attempt === generation && active()
  // Overlap the next network round trip with JPEG decoding.
  pull()
  if (bytes.length > 5) await display($('image'), bytes.subarray(5), current)
  else if (!fastFrames || !lastDrawn) throw Error()
  if (!current()) return
  if (reconnecting) {
    reconnecting = false
    retry.reset()
  }
  lastDrawn = id
  elapsed.push(performance.now() - started)
  stats()
}
function stats() {
  count++
  const now = performance.now(),
    duration = now - sample
  if (duration < 1000) return
  const fps = (count * 1000) / duration
  const latency = elapsed.length
    ? Math.round(elapsed.reduce((a, b) => a + b, 0) / elapsed.length)
    : 0
  tunePulls(now, fps, latency)
  const ms = elapsed.length ? ' · ' + latency + ' ms' : ''
  $('stats').textContent =
    (relay ? 'Relay' : 'WebRTC') + ' · E2EE · ' + fps.toFixed(1) + ' fps' + ms
  count = 0
  elapsed = []
  sample = now
}

function bubble(body, mine) {
  if (typeof body !== 'string' || body.length > 500 || !body.trim()) throw Error()
  const p = document.createElement('p')
  p.textContent = body
  if (mine) p.className = 'mine'
  const log = $('messages')
  if (log.childElementCount >= 80) log.firstChild.remove()
  log.append(p)
  log.scrollTop = log.scrollHeight
  if (!mine && $('chat').hidden) {
    $('dock').classList.add('unread')
    $('toggle').querySelector('span').textContent = 'Chat (' + ++unread + ')'
  }
}
$('talk').onsubmit = (event) => {
  event.preventDefault()
  const body = $('message').value.trim()
  if (!active() || !body) return
  control({ type: 'chat', body })
  bubble(body, true)
  $('message').value = ''
}
let foldTimer
function controls(show) {
  if (host) return
  clearTimeout(foldTimer)
  $('dock').classList.toggle('folded', !show)
  $('fold').setAttribute('aria-expanded', String(show))
  $('fold').title = $('fold').querySelector('span').textContent = show
    ? 'Hide controls'
    : 'Show controls'
  if (show && $('chat').hidden) foldTimer = setTimeout(() => controls(false), 6000)
}
function chat(open) {
  if (open) keyboard?.close()
  $('chat').hidden = !open
  $('toggle').setAttribute('aria-expanded', String(open))
  unread = 0
  $('dock').classList.remove('unread')
  $('toggle').querySelector('span').textContent = 'Chat'
  $('messages').scrollTop = $('messages').scrollHeight
  controls(true)
}
$('toggle').onclick = () => chat($('chat').hidden)
$('hide').onclick = () => {
  chat(false)
  $('toggle').hidden = false
}
$('fold').onclick = () => {
  const folded = $('dock').classList.contains('folded')
  if (!$('chat').hidden) chat(false)
  controls(folded)
}
$('dock').addEventListener('pointerdown', () => clearTimeout(foldTimer))
$('dock').addEventListener('click', (e) => {
  if (active() && !e.target.closest('#fold') && !$('dock').classList.contains('folded'))
    controls(true)
})
$('viewport').onclick = (event) => {
  if (host || !active()) return
  if (!$('chat').hidden) chat(false)
  else if (!pointer.tap(event, lastDrawn)) controls($('dock').classList.contains('folded'))
}
function toggleLabel(id, on, yes, no) {
  const button = $(id)
  button.title = button.querySelector('span').textContent = on ? yes : no
  button.setAttribute('aria-pressed', String(on))
}
function showDisplay(value) {
  const button = $('singleDisplay')
  if (!button) return
  displayState = value
  button.hidden = !['on', 'ready', 'disabled'].includes(value)
  button.disabled = false
  toggleLabel('singleDisplay', value === 'on', 'Restore displays', 'Single Display Mode')
}
if (!host && $('singleDisplay'))
  $('singleDisplay').onclick = () => {
    if (!active() || displayPending) return
    if (displayState === 'disabled')
      return pointer.notice(
        'On your Mac, open Dive → Settings → Display and allow Single Display Mode.'
      )
    if (!['on', 'ready'].includes(displayState)) return
    keyboard.close()
    displayPending = true
    $('singleDisplay').disabled = true
    pointer.notice(displayState === 'on' ? 'Restoring displays…' : 'Mirroring all displays…')
    control({ type: 'singleDisplay', enabled: displayState !== 'on' })
  }
$('zoom').onclick = () => {
  const view = $('viewport')
  const enlarged = view.classList.toggle('large')
  toggleLabel('zoom', enlarged, 'Fit to screen', 'Zoom in')
  view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2
  view.scrollTop = (view.scrollHeight - view.clientHeight) / 2
}
$('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    $('full').hidden = true
  }
}
document.addEventListener('fullscreenchange', () =>
  toggleLabel('full', !!document.fullscreenElement, 'Exit full screen', 'Full screen')
)
document.addEventListener('keydown', (event) => {
  if (host || !active()) return
  if (event.key === 'Tab') controls(true)
  if (event.key === 'Escape' && !$('chat').hidden) chat(false)
})
$('stop').onclick = () => finish()
$('retry').onclick = () => location.reload()
$('resumeLogin').onclick = () => {
  if (phase !== 'reconnecting' || $('resumeLogin').hidden) return
  retry.cancel()
  signInToMac()
}
window.addEventListener('online', retry.wake)
window.addEventListener('offline', () => {
  // Never leave a password form waiting for an unreachable Mac.
  if (phase === 'unlocking') lost()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) retry.wake()
})
window.addEventListener('pagehide', () => finish())
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})
function clearOldLink() {
  if (location.hash) history.replaceState(null, '', location.pathname)
}
window.addEventListener('hashchange', clearOldLink)
async function signInToMac() {
  const { id, view } = target
  const attempt = generation
  $('stop').hidden = false
  $('stop').querySelector('span').textContent = 'Cancel'
  document.body.className = ''
  document.title = 'Mac sign-in · Tesla Dive'
  stage('unlocking', 'Mac sign-in', 'Opening Mac sign-in…', 'Connecting to Screen Sharing.', 120)
  try {
    const { unlock } = await import('./unlock.js')
    if (attempt !== generation || phase !== 'unlocking') return
    closeLogin = unlock({
      stage,
      id,
      view,
      connected(loginSocket) {
        if (attempt !== generation || phase !== 'unlocking') return loginSocket.close()
        closeLogin = undefined
        phase = 'idle'
        connect(id, loginSocket).catch(lost)
      },
      lost,
      fail: (message) => finish(message, 'Sign-in ended'),
    })
  } catch {
    if (attempt === generation) lost()
  }
}
async function initialize() {
  clearOldLink()
  if (!window.isSecureContext || !crypto.subtle || !window.WebSocket) {
    return finish('This browser needs HTTPS, Web Crypto and WebSocket support.')
  }
  if (role === 'link') return linkComputer()
  if (host) {
    $('place').textContent = 'ON YOUR MAC'
    $('title').textContent = 'Tesla Dive'
    if (!bridge) return finish('Open the app from the Dive menu.', 'Use the Mac app')
    return connect()
  }
  return login(
    (id, locked) => {
      if (phase !== 'idle') return
      // This identifier only groups retries of one deliberate selection.
      // It grants no access and is discarded when the page or session ends.
      const view = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) =>
        n.toString(16).padStart(2, '0')
      ).join('')
      target = { id, view }
      audio.unlock().catch(() => {})
      if (locked) return signInToMac()
      connect(id).catch(lost)
    },
    () => phase === 'idle'
  )
}
initialize().catch(fail)
