// SPDX-License-Identifier: GPL-3.0-only
// Loaded only on the dashboard stream route. The hub permits same-origin fetch and blob images.
if (document.documentElement.dataset.role === 'car') {
  followSignInKeyboard()
  const email = document.getElementById('email')
  if (email) email.placeholder = 'Email address'
}
if (
  document.documentElement.dataset.role === 'car' &&
  !document.querySelector('link[href="/app/media/viewer.css"]')
) {
  const theme = document.createElement('link')
  theme.rel = 'stylesheet'
  theme.href = '/app/media/viewer.css'
  document.head.append(theme)

  async function artwork(file, container, name) {
    const res = await fetch('/app/media/' + file, { mode: 'same-origin', credentials: 'omit' })
    if (!res.ok) return
    const image = new Image()
    image.alt = ''
    image.className = name
    const url = URL.createObjectURL(await res.blob())
    try {
      image.src = url
      await image.decode()
      container.prepend(image)
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  // A failed decorative request must never block login, cancel or reconnect.
  void Promise.allSettled([
    artwork('supercharger.webp', document.querySelector('#scene'), 'car-photo'),
    artwork('tesla-dive-white.svg', document.querySelector('header strong'), 'car-logo'),
  ])
}

// In-car keyboards can overlay the page without resizing the visual viewport.
function followSignInKeyboard() {
  const panel = document.getElementById('panel')
  const setup = document.getElementById('setup')
  const login = document.getElementById('login')
  const verify = document.getElementById('verify')
  const viewport = window.visualViewport
  const keyboard = navigator.virtualKeyboard
  const touchscreen = matchMedia(
    '(pointer: coarse) and (min-width: 900px) and (orientation: landscape)'
  )
  const motion = matchMedia('(prefers-reduced-motion: no-preference)')
  const tesla = /Tesla/i.test(navigator.userAgent)
  let reportsKeyboard = false
  let slide, frame

  function fit() {
    frame = null
    const signingIn = !setup.hidden && (!login.hidden || !verify.hidden)
    const focused = document.activeElement?.matches('#email, #code')
    const top = viewport?.offsetTop ?? 0
    const height = viewport?.height ?? window.innerHeight
    const bounds = keyboard?.boundingRect
    let available = 0
    if (signingIn && (focused || setup.hasAttribute('data-keyboard'))) {
      if (bounds?.height && bounds.top > top) available = Math.min(height, bounds.top - top)
      else if (height < window.innerHeight - 80) available = height
      if (available) reportsKeyboard = true
      else if (focused && !reportsKeyboard && (tesla || touchscreen.matches)) {
        available = height > 520 ? Math.max(300, height / 2) : height
      }
    }
    const position = available ? top + '/' + available : null
    if (setup.getAttribute('data-keyboard') === position) return

    const before = panel.getBoundingClientRect().top
    slide?.cancel()
    if (available) {
      setup.dataset.keyboard = position
      setup.style.setProperty('--keyboard-top', top + 'px')
      setup.style.setProperty('--keyboard-space', available + 'px')
    } else {
      delete setup.dataset.keyboard
      setup.style.removeProperty('--keyboard-top')
      setup.style.removeProperty('--keyboard-space')
    }
    const delta = before - panel.getBoundingClientRect().top
    if (signingIn && motion.matches && Math.abs(delta) > 1) {
      slide = panel.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
        { duration: 240, easing: 'cubic-bezier(.2,.75,.25,1)' }
      )
    }
  }
  function schedule() {
    if (frame == null) frame = requestAnimationFrame(fit)
  }
  panel.addEventListener('focusin', schedule)
  panel.addEventListener('focusout', schedule)
  keyboard?.addEventListener('geometrychange', schedule)
  viewport?.addEventListener('resize', schedule)
  viewport?.addEventListener('scroll', schedule)
  window.addEventListener('resize', schedule)
  const observer = new MutationObserver(schedule)
  for (const el of [login, verify, setup]) observer.observe(el, { attributeFilter: ['hidden'] })
}
