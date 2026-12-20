// SPDX-License-Identifier: GPL-3.0-only
'use client'
import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { account, preview } from './account'

export default function Pair() {
  const [email, setEmail] = useState('')
  const [request, setRequest] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [seconds, setSeconds] = useState(0)
  const [recovery, setRecovery] = useState(false)
  const second = !!request?.second
  const code = useRef(null)
  const modal = useRef(null)
  const address = useRef(null)
  useLayoutEffect(() => {
    if (!request) return
    const dialog = modal.current
    const viewport = window.visualViewport
    const keyboard = navigator.virtualKeyboard
    // Some in-car keyboards overlay the page without resizing either viewport.
    const inCar = /Tesla/i.test(navigator.userAgent)
    const touchDisplay = matchMedia('(pointer: coarse) and (min-width: 900px) and (orientation: landscape)')
    const motion = matchMedia('(prefers-reduced-motion: no-preference)')
    let slide
    function fitKeyboard() {
      const top = viewport?.offsetTop ?? 0
      const height = viewport?.height ?? window.innerHeight
      const overlay = inCar || touchDisplay.matches
      const compact = overlay || height <= 520
      const bounds = keyboard?.boundingRect
      let available = height
      if (bounds?.height && bounds.top > top) {
        available = Math.min(height, bounds.top - top)
      } else if (overlay && height > 520 && height >= window.innerHeight - 1) {
        // Reserve the lower half only when the keyboard reports no geometry.
        available = Math.max(320, height / 2)
      }
      const before = dialog.getBoundingClientRect().top
      slide?.cancel()
      dialog.toggleAttribute('data-compact', compact)
      dialog.style.setProperty('--visible-top', top + 'px')
      dialog.style.setProperty('--visible-height', available + 'px')
      // Move from the current painted position, including mid-animation resizes.
      const delta = before - dialog.getBoundingClientRect().top
      if (motion.matches && Math.abs(delta) > 1) {
        slide = dialog.animate(
          [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
          { duration: 240, easing: 'cubic-bezier(.2,.75,.25,1)' }
        )
      }
    }
    keyboard?.addEventListener('geometrychange', fitKeyboard)
    viewport?.addEventListener('resize', fitKeyboard)
    viewport?.addEventListener('scroll', fitKeyboard)
    window.addEventListener('resize', fitKeyboard)
    if (!dialog.open) {
      dialog.toggleAttribute(
        'data-gutter',
        window.innerWidth > document.documentElement.clientWidth
      )
      dialog.style.removeProperty('--visible-height')
      dialog.style.removeProperty('--visible-top')
      dialog.toggleAttribute('data-compact', inCar || touchDisplay.matches)
      dialog.showModal()
      window.dispatchEvent(new CustomEvent('dive-pairing', { detail: true }))
    }
    fitKeyboard()
    code.current.focus({ preventScroll: true })
    return () => {
      slide?.cancel()
      keyboard?.removeEventListener('geometrychange', fitKeyboard)
      viewport?.removeEventListener('resize', fitKeyboard)
      viewport?.removeEventListener('scroll', fitKeyboard)
      window.removeEventListener('resize', fitKeyboard)
    }
  }, [request])
  function closeDialog() {
    code.current.value = ''
    modal.current.close()
    window.dispatchEvent(new CustomEvent('dive-pairing', { detail: false }))
    setRecovery(false)
    setRequest(null)
    setError('')
    address.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!request) return
    const until = Date.now() + 60000
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
      setSeconds(left)
      if (!left) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [request])

  async function send(verify) {
    if (busy) return
    setError('')
    let navigating = false
    setBusy(verify ? 'Checking…' : 'Sending…')
    try {
      if (!verify) {
        // Autofill may update the input without firing a React change event.
        const recipient = request ? email : address.current.value.trim()
        const data = await account('request', { email: recipient })
        if (!data.request) throw Error()
        setEmail(recipient)
        setSeconds(60)
        setRequest(data)
        if (code.current) code.current.value = ''
        return
      }
      const value = code.current.value
      const result = await account('verify', { request: request.request, code: value })
      if (result.second && result.request) {
        code.current.value = ''
        setRequest(result)
        return
      }
      if (result.ok !== true) throw Error()
      location.reload()
      navigating = true
    } catch (e) {
      if (!request) address.current.focus({ preventScroll: true })
      setError(
        e.message === 'code'
          ? 'Invalid or expired code. Try again.'
          : e.message === 'limit'
            ? 'Too many attempts. Try again later.'
            : verify
              ? 'Couldn’t verify the code. Try again.'
              : 'Couldn’t send the code. Try again.'
      )
      if (verify) {
        code.current.focus()
        code.current.select()
      }
    } finally {
      // Navigation starts asynchronously. Keep Verify locked until the document changes.
      if (!navigating) setBusy('')
    }
  }
  return (
    <>
      <form
        id="handoff"
        aria-label="Sign in with email"
        onSubmit={(e) => {
          e.preventDefault()
          send(false)
        }}
      >
        <input
          ref={address}
          id="email"
          type="email"
          aria-label="Email address"
          required
          maxLength={254}
          autoComplete="email"
          placeholder="Email address"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={!!busy}
        />

        <button type="submit" disabled={!!busy}>
          <span className={!request && busy ? 'pending' : ''}>{'Sign in'}</span>
          {!request && busy && <span className="sending">{busy}</span>}
        </button>
        <span role="status" className="error">
          {!request && error}
        </span>
      </form>
      <dialog
        className="pair-modal"
        ref={modal}
        aria-labelledby="pair-title"
        onCancel={(e) => {
          e.preventDefault()
          if (!busy) closeDialog()
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (request) send(true)
          }}
        >
          <button
            type="button"
            aria-label="Close pairing"
            disabled={!!busy}
            className="pair-close"
            onClick={closeDialog}
          >
            ×
          </button>
          <img width="54" height="42" src="/media/tesla-dive.svg" alt="" />
          <h2 id="pair-title">
            {second ? (recovery ? 'Recovery code' : 'Authenticator code') : 'Check your email'}
          </h2>
          <p id="destination">
            {!request
              ? 'Sending code…'
              : second
                ? recovery
                  ? 'Your single-use recovery code turns off 2FA. Set it up again after sign-in.'
                  : 'Enter the six digits from your authenticator app.'
                : preview()
                  ? 'Preview code · 123456'
                  : 'Enter the code sent to ' + email}
          </p>
          <input
            disabled={!request}
            ref={code}
            id="otp"
            aria-describedby="destination"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label={
              recovery
                ? 'Recovery code'
                : second
                  ? 'Authenticator code'
                  : 'Six-digit verification code'
            }
            placeholder={recovery ? '16 digits' : '000000'}
            style={recovery ? { fontSize: 18, letterSpacing: '0.04em' } : undefined}
            pattern={recovery ? '[0-9]{16}' : '[0-9]{6}'}
            maxLength={recovery ? 16 : 6}
            required
            readOnly={!!busy}
            onInput={(e) => {
              e.target.value = e.target.value.replace(/\D/g, '')
            }}
          />

          <span className="error" role="status">
            {error}
          </span>
          <button type="submit" className="verify" disabled={!request || !!busy}>
            {busy || 'Verify'}
          </button>
          <div className="pair-actions">
            <button type="button" disabled={!!busy} onClick={closeDialog}>
              Change email
            </button>
            {second ? (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => {
                  setRecovery(!recovery)
                  setError('')
                  code.current.value = ''
                  code.current.focus()
                }}
              >
                {recovery ? 'Use authenticator' : 'Use recovery code'}
              </button>
            ) : (
              <button type="button" disabled={!!busy || seconds > 0} onClick={() => send(false)}>
                {seconds ? 'Resend in ' + seconds + 's' : 'Resend code'}
              </button>
            )}
          </div>
        </form>
      </dialog>
    </>
  )
}
