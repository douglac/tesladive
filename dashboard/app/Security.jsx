// SPDX-License-Identifier: GPL-3.0-only
'use client'
import { useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { account } from './account'

const failures = {
  recent: 'For your security, sign out and sign in again before starting setup.',
  setup: 'Setup expired. Close Settings and start again.',
  limit: 'Too many attempts. Wait a minute and try again.',
  code: 'Invalid or already used. Try the next code from your authenticator.',
  login: 'Session expired. Sign in again.',
}

export default function Security({ user, refresh }) {
  const dialog = useRef(null)
  const [setup, setSetup] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const enabled = !!user.twoFactor
  const action = enabled ? 'disable' : setup ? 'enable' : 'begin'
  function reset() {
    setSetup(null)
    setError('')
    setDone('')
    dialog.current.querySelector('form')?.reset()
  }
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const field = e.currentTarget.elements.code
    const code = field?.value
    if (field) field.value = ''
    setBusy(true)
    setError('')
    try {
      const result = await account('security', { action, code, email: user.email })
      if (action === 'begin') setSetup(result)
      else {
        setSetup(null)
        setDone(
          action === 'enable'
            ? 'Two-factor authentication is on.'
            : 'Two-factor authentication is off.'
        )
        await refresh()
      }
    } catch (e) {
      setError(failures[e.message] || 'Could not update your settings. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button onClick={() => dialog.current.showModal()}>Settings</button>
      <dialog
        className="security"
        ref={dialog}
        aria-labelledby="security-title"
        onClose={reset}
        onCancel={(e) => {
          if (busy) e.preventDefault()
        }}
      >
        <h2 id="security-title">Settings</h2>
        <h3>Two-factor authentication</h3>
        {done ? (
          <p role="status">{done}</p>
        ) : (
          <form onSubmit={submit}>
            {enabled ? (
              <p>On · Enter a new authenticator code to turn off this extra step.</p>
            ) : setup ? (
              <>
                <p>Scan with your authenticator app.</p>
                <QRCodeSVG
                  size={156}
                  marginSize={4}
                  value={
                    'otpauth://totp/Tesla%20Dive:' +
                    encodeURIComponent(user.email) +
                    '?secret=' +
                    setup.secret +
                    '&issuer=Tesla%20Dive'
                  }
                />
                <details>
                  <summary>Enter key manually</summary>
                  <code>{setup.secret}</code>
                </details>
                <div className="backup">
                  Recovery code<code>{setup.recovery}</code>
                  <label>
                    <input type="checkbox" required /> I saved this code somewhere safe.
                  </label>
                </div>
              </>
            ) : (
              <p>
                Off · Add an authenticator code after your email code. Only this browser will stay
                signed in when you make a change.
              </p>
            )}
            {action !== 'begin' && (
              <label>
                Authenticator code
                <input
                  name="code"
                  placeholder="000000"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
              </label>
            )}
            {error && <div role="alert">{error}</div>}
            <button className="action" disabled={busy}>
              {busy
                ? 'Please wait…'
                : action === 'begin'
                  ? 'Set up authenticator'
                  : enabled
                    ? 'Turn off 2FA'
                    : 'Verify and turn on'}
            </button>
          </form>
        )}
        <button type="button" disabled={busy} onClick={() => dialog.current.close()}>
          {setup ? 'Cancel' : 'Close'}
        </button>
      </dialog>
    </>
  )
}
