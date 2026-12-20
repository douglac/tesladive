// SPDX-License-Identifier: GPL-3.0-only
'use client'
import { useEffect, useRef, useState } from 'react'
import { account } from './account'

const key = 'dive:vehicle-browser'
const errors = {
  disabled: 'Tesla linking is not available on this server yet.',
  expired: 'This link expired. Connect your Tesla account again.',
  reconnect: 'Reconnect your Tesla account to continue.',
  browser: 'Allow site storage to remember a vehicle.',
  limit: 'Please wait before trying again.',
  vehicle: 'That vehicle is no longer available. Refresh the list.',
}

export default function Vehicle({ enabled }) {
  const dialog = useRef(null)
  const started = useRef(false)
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [choice, setChoice] = useState('')
  const selected = state?.vehicles?.find((v) => v.id === state.selected)
  async function run(action, extra = {}) {
    setBusy(true)
    setError('')
    try {
      let browser
      try {
        browser = localStorage.getItem(key)
        if (!browser) {
          if (action === 'status') browser = crypto.randomUUID()
          else {
            browser = crypto.randomUUID()
            localStorage.setItem(key, browser)
          }
        }
      } catch {
        throw Error('browser')
      }
      const data = await account('vehicle', { action, browser, ...extra })
      if (action === 'authorize') {
        if (new URL(data.url).origin !== 'https://auth.tesla.com') throw Error('tesla')
        location.assign(data.url)
        return
      }
      setState(data)
      setChoice(data.selected || '')
      if (action === 'select') dialog.current?.close()
    } catch (e) {
      setError(errors[e.message] || 'Could not reach Tesla. Try again.')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    const params = new URLSearchParams(location.search)
    const callback = params.has('state') && (params.has('code') || params.has('error'))
    if (callback || location.hash === '#vehicle') {
      history.replaceState(null, '', location.pathname)
      dialog.current.showModal()
      if (!enabled) {
        setError(errors.disabled)
        return
      }
      if (params.has('error')) {
        setError('Tesla access was not granted. You can continue without it.')
        return
      }
      if (callback) {
        void run('callback', { code: params.get('code'), state: params.get('state') })
        return
      }
    }
    if (enabled) void run('status')
  }, [enabled])
  return (
    <>
      {enabled && (
        <button
          className="vehicle-link"
          onClick={() => {
            dialog.current.showModal()
            void run('status')
          }}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          >
            <path d="m4 10 2-5h12l2 5 2 2v6h-3v-2H5v2H2v-6l2-2Zm0 0h16M5 13h3m8 0h3" />
          </svg>
          {selected?.name || (state?.connected ? 'Choose your Tesla' : 'Connect Tesla')}
          <small>{selected ? 'Change' : 'Optional'}</small>
        </button>
      )}
      <dialog className="vehicle" ref={dialog} aria-labelledby="vehicle-title">
        <div className="account-tag">Optional · Skydive</div>
        <h2 id="vehicle-title">{state?.connected ? 'Choose your Tesla' : 'Connect Tesla'}</h2>
        {enabled &&
          (state?.connected ? (
            <>
              <p>
                In your parked Tesla, select this car to remember it in this browser. Each browser
                has its own choice.
              </p>
              <fieldset disabled={busy}>
                <legend>Vehicles</legend>
                {state.vehicles.map((v) => (
                  <label key={v.id}>
                    <input
                      type="radio"
                      name="vehicle"
                      checked={choice === v.id}
                      onChange={() => setChoice(v.id)}
                    />
                    {v.name}
                  </label>
                ))}
                {!state.vehicles.length && <p>No authorized vehicles found.</p>}
              </fieldset>
              <button
                className="action"
                disabled={busy || !state.vehicles.some((v) => v.id === choice)}
                onClick={() => run('select', { id: choice })}
              >
                Use in this browser
              </button>
              {selected && (
                <button disabled={busy} onClick={() => run('forget')}>
                  Forget this browser’s choice
                </button>
              )}
              <button disabled={busy} onClick={() => run('refresh')}>
                Refresh vehicles
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      'Remove Tesla access from Dive and clear vehicle choices for all browsers on this account?'
                    )
                  )
                    void run('disconnect')
                }}
              >
                Disconnect Tesla
              </button>
            </>
          ) : (
            <>
              <p>
                Ask Skydive about your battery during a live session. Sign in with Tesla, then
                choose a vehicle in each car’s browser.
              </p>
              <button className="action" disabled={busy} onClick={() => run('authorize')}>
                Continue with Tesla ↗
              </button>
            </>
          ))}
        {busy && <p role="status">Connecting…</p>}
        {error && <p role="alert">{error}</p>}
        {error && state?.connected && (
          <button disabled={busy} onClick={() => run('authorize')}>
            Reconnect Tesla
          </button>
        )}
        <button onClick={() => dialog.current.close()}>
          {state?.connected ? 'Done' : 'Not now'}
        </button>
      </dialog>
    </>
  )
}
