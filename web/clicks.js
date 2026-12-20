// SPDX-License-Identifier: GPL-3.0-only
const unit = (v) => Number.isFinite(v) && v >= 0 && v < 1

// Match object-fit: contain. The client rectangle already accounts for
// scrolling, browser zoom and the viewer's 2x pan surface.
export function imagePoint(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect()
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
  const width = canvas.width * scale
  const height = canvas.height * scale
  const x = (clientX - rect.left - (rect.width - width) / 2) / width
  const y = (clientY - rect.top - (rect.height - height) / 2) / height
  if (unit(x) && unit(y)) return { x, y }
}

// A tap must refer to an actual, recent frame sent by this host. Use only
// the host's clock so the browser and Mac don't need synchronized clocks.
export function clickReceiver(native, clock = () => performance.now()) {
  const frames = new Map()
  let last = 0
  const recent = (id) => frames.has(id) && clock() - frames.get(id) <= 2500
  return {
    recent,
    frame(id) {
      frames.set(id, clock())
      if (frames.size > 32) frames.delete(frames.keys().next().value)
    },
    async receive({ id, frame, x, y, type, dx, dy, endX, endY }) {
      if (!Number.isSafeInteger(id) || id <= last) throw Error()
      if (type === 'missionControl') {
        last = id
        if (!recent(frame)) return 'stale'
        return native('missionControl', String(id))
      }
      if (!unit(x) || !unit(y)) throw Error()
      last = id
      if (!recent(frame)) return 'stale'
      const point = { id, x, y }
      if (type === 'scroll') {
        if (![dx, dy].every((n) => Number.isInteger(n) && Math.abs(n) <= 480) || (!dx && !dy))
          throw Error()
        Object.assign(point, { kind: type, dx, dy })
      } else if (type === 'drag') {
        if (!unit(endX) || !unit(endY)) throw Error()
        Object.assign(point, { kind: type, endX, endY })
      }
      return native('click', JSON.stringify(point))
    },
  }
}

const hints = {
  off: 'On your Mac, turn on Dive → Allow Remote Clicks.',
  permission:
    'On your Mac, choose Dive → Allow Clicks Without VNC… and grant Accessibility access.',
  display: 'The Mac display changed. Reconnect to enable clicks.',
  stale: 'Click skipped. Wait for a fresh picture.',
  unavailable: 'Could not confirm the click. Check the Mac screen before trying again.',
}

export function viewerClicks(send, frameNow) {
  const canvas = document.getElementById('image')
  const button = document.getElementById('pointer')
  const marker = document.getElementById('clickMarker')
  const note = document.getElementById('clickStatus')
  const desktops = document.getElementById('desktops')
  let supportsDesktops = false
  function desktopsVisible(visible) {
    desktops.setAttribute('aria-pressed', String(visible))
  }
  desktops.onclick = () => {
    if (!supportsDesktops) return notice('Update Tesla Dive on your Mac to use Mission Control.')
    if (state !== 'ready') return notice(hints[state])
    if (!enabled) return notice('Enable clicks to use Mission Control.')
    const frame = frameNow()
    if (!frame || pending || document.hidden) return
    pending = ++serial
    desktops.setAttribute('aria-busy', 'true')
    timeout = setTimeout(() => result(pending, 'unavailable'), 3500)
    send({ type: 'missionControl', id: pending, frame })
  }
  let gestures = false,
    scrollTimer,
    queued,
    hold,
    state,
    resume = true,
    enabled = false,
    press,
    serial = 0,
    pending,
    hideNote,
    hideMarker,
    timeout
  function notice(message) {
    clearTimeout(hideNote)
    note.textContent = message
    note.hidden = false
    hideNote = setTimeout(() => {
      note.hidden = true
    }, 4000)
  }
  function set(on) {
    cancel()
    enabled = on
    canvas.classList.toggle('gestures', on && gestures)
    button.setAttribute('aria-pressed', String(on))
    button.title = button.querySelector('span').textContent = on
      ? 'Switch to view only'
      : 'Enable clicks'
    canvas.classList.toggle('clickable', on)
  }
  function policy(value, supports = gestures, spaces = supportsDesktops) {
    supportsDesktops = spaces
    desktops.hidden = false
    gestures = supports
    if (!['off', 'permission', 'display', 'ready'].includes(value)) return
    const initial = !state
    state = value
    button.hidden = false
    // A local preference change mid-stream must never turn a viewer gesture
    // into a click until the viewer chooses to resume.
    set(initial && resume && state === 'ready')
    if (!initial) notice(hints[state] || 'Clicks available. Tap the pointer to enable them.')
  }
  button.onclick = () => {
    if (state !== 'ready') return notice(hints[state])
    set(!enabled)
    notice(
      enabled
        ? gestures
          ? 'Tap to click, swipe to scroll or hold then drag.'
          : 'Tap the picture to click on your Mac.'
        : 'View only'
    )
  }
  const fit = () =>
    enabled &&
    gestures &&
    !document.hidden &&
    document.getElementById('chat').hidden &&
    !canvas.parentElement.classList.contains('large')
  const modified = (e) => e.ctrlKey || e.altKey || e.shiftKey || e.metaKey
  function mark(x, y) {
    marker.style.left = x + 'px'
    marker.style.top = y + 'px'
    clearTimeout(hideMarker)
    marker.classList.remove('sent')
    marker.hidden = false
  }
  function cancel() {
    if (press?.drag) {
      marker.hidden = true
      note.hidden = true
    }
    clearTimeout(hold)
    clearTimeout(scrollTimer)
    scrollTimer = queued = press = undefined
    canvas.classList.remove('dragging')
  }
  function gesture(type, point, fields) {
    const frame = frameNow()
    if (!fit() || !frame || pending) return
    send({ type, frame, id: ++serial, ...point, ...fields })
  }
  function scroll(point, x, y) {
    queued ??= { point, x: 0, y: 0 }
    queued.x += x
    queued.y += y
    if (scrollTimer !== undefined) return
    scrollTimer = setTimeout(() => {
      const limit = (n) => Math.max(-480, Math.min(480, Math.round(n)))
      const dx = limit(queued.x),
        dy = limit(queued.y),
        origin = queued.point
      queued = scrollTimer = undefined
      if (dx || dy) gesture('scroll', origin, { dx, dy })
    }, 50)
  }
  document.addEventListener('pointerdown', (e) => {
    cancel()
    if (
      !enabled ||
      e.target !== canvas ||
      !e.isTrusted ||
      !e.isPrimary ||
      e.button !== 0 ||
      modified(e)
    )
      return
    const x = e.clientX,
      y = e.clientY
    const origin = fit() && !pending && imagePoint(canvas, x, y)
    press = { id: e.pointerId, x, y, lastX: x, lastY: y, at: performance.now(), origin }
    if (origin) {
      canvas.setPointerCapture(e.pointerId)
      hold = setTimeout(() => {
        if (!press || press.moved || !fit()) return
        press.drag = true
        mark(x, y)
        canvas.classList.add('dragging')
        notice('Drag an item and release to drop it.')
      }, 500)
    }
  })
  function move(e) {
    if (!press) return
    if (!e.isTrusted || press.id !== e.pointerId || modified(e)) return cancel()
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 10) return
    clearTimeout(hold)
    if (!press.origin || !fit()) return cancel()
    press.moved = true
    if (press.drag) mark(e.clientX, e.clientY)
    else {
      const dx = e.clientX - press.lastX,
        dy = e.clientY - press.lastY
      if (dx || dy) scroll(press.origin, dx, dy)
      press.lastX = e.clientX
      press.lastY = e.clientY
    }
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', (e) => {
    clearTimeout(hold)
    move(e)
    if (!press) return
    const start = press
    if (start.drag) {
      cancel()
      const end = imagePoint(canvas, e.clientX, e.clientY)
      if (start.moved && end && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10)
        gesture('drag', start.origin, { endX: end.x, endY: end.y })
    } else if (start.moved) press = undefined
  })
  canvas.addEventListener('contextmenu', (e) => {
    if (fit()) e.preventDefault()
  })
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!fit() || !e.isTrusted || modified(e) || press) return
      const point = imagePoint(canvas, e.clientX, e.clientY)
      if (!point) return
      e.preventDefault()
      const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? canvas.clientHeight : 1
      scroll(point, -e.deltaX * scale, -e.deltaY * scale)
    },
    { passive: false }
  )
  document.addEventListener('pointercancel', cancel)
  document.addEventListener('visibilitychange', cancel)
  window.addEventListener('blur', cancel)
  window.addEventListener('resize', cancel)
  canvas.parentElement.addEventListener('scroll', cancel)
  function tap(event, frame) {
    if (!enabled) return false
    const start = press
    if (!start && window.PointerEvent) return true
    cancel()
    if (
      !event.isTrusted ||
      document.hidden ||
      event.button !== 0 ||
      event.target !== canvas ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.metaKey ||
      (window.PointerEvent &&
        (!start ||
          performance.now() - start.at > 650 ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10))
    )
      return true
    const point = imagePoint(canvas, event.clientX, event.clientY)
    if (!point) return false
    if (!frame || pending) return true
    mark(event.clientX, event.clientY)
    pending = ++serial
    timeout = setTimeout(() => result(pending, 'unavailable'), 3500)
    send({ type: 'click', id: pending, frame, ...point })
    return true
  }
  function result(id, status) {
    if (!pending || pending !== id) {
      if (['off', 'permission', 'display'].includes(status) && state !== status) policy(status)
      return
    }
    pending = undefined
    clearTimeout(timeout)
    if (desktops.hasAttribute('aria-busy')) {
      desktops.removeAttribute('aria-busy')
      if (['off', 'permission', 'display'].includes(status)) policy(status)
      else if (status !== 'sent') notice('Could not open Mission Control. Try again.')
      return
    }
    if (status === 'sent') {
      marker.classList.add('sent')
      hideMarker = setTimeout(() => {
        marker.hidden = true
      }, 360)
    } else {
      marker.hidden = true
      if (['off', 'permission', 'display'].includes(status)) policy(status)
      else notice(hints[status] || hints.unavailable)
    }
  }
  function close() {
    if (state) resume = enabled
    desktops.setAttribute('aria-pressed', 'false')
    desktops.hidden = true
    desktops.removeAttribute('aria-busy')
    supportsDesktops = false
    gestures = false
    state = undefined
    set(false)
    clearTimeout(timeout)
    clearTimeout(hideNote)
    clearTimeout(hideMarker)
    pending = undefined
    marker.hidden = note.hidden = button.hidden = true
  }
  return { policy, tap, result, close, notice, desktopsVisible }
}
