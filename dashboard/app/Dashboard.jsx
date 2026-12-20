// SPDX-License-Identifier: GPL-3.0-only
'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import { account, preview } from './account'
import Vehicle from './Vehicle'
import Security from './Security'
import Pair from './Pair'

const local =
  typeof window !== 'undefined' && location.hostname === '127.0.0.1'
    ? location.origin
    : 'http://127.0.0.1:4765'
const labels = {
  online: 'Available',
  offline: 'Offline',
  locked: 'Mac locked',
  unlockable: 'Mac locked',
  permission: 'Screen recording required',
  busy: 'In use',
}
function ComputerIcon() {
  return (
    <svg
      aria-hidden="true"
      width="36"
      height="36"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <rect x="3" y="5" width="26" height="18" rx="2" />
      <path d="M16 23v4m-6 0h12" />
    </svg>
  )
}

export default function Dashboard() {
  const [user, setUser] = useState()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [onMac, setOnMac] = useState(false)
  const [demo, setDemo] = useState(false)
  const [connecting, setConnecting] = useState(null)
  const [playing, setPlaying] = useState(null)
  const popup = useRef(null)
  const timeout = useRef()
  const generation = useRef(0)
  const dialog = useRef(null)
  const refresh = useCallback(async () => {
    const id = ++generation.current
    try {
      const result = await account('me')
      if (id !== generation.current) return
      setUser(result)
      setError('')
    } catch (e) {
      if (id !== generation.current) return
      if (e.message === 'login') {
        setUser(null)
        setError('')
        setNotice('')
      } else setError('Connection lost. Retrying…')
    }
  }, [])
  useEffect(() => {
    setDemo(preview())
    // iPads in desktop mode also report MacIntel. Only the Mac can run the host.
    setOnMac(
      !/Tesla|Android|iPhone|iPad/i.test(navigator.userAgent) &&
        navigator.maxTouchPoints <= 1 &&
        /Mac/i.test(navigator.userAgentData?.platform || navigator.platform)
    )
    refresh()
    const poll = setInterval(() => {
      if (!document.hidden) refresh()
    }, 5000)
    window.addEventListener('focus', refresh)
    return () => {
      generation.current++
      clearInterval(poll)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  const email = user?.email
  useEffect(() => {
    if (!email) return
    async function receive(event) {
      const source = popup.current
      if (!source || event.origin !== local || event.source !== source) return
      clearTimeout(timeout.current)
      switch (event.data?.type) {
        case 'ready':
          source.postMessage({ type: 'account', email }, local)
          setNotice('')
          break
        case 'linked':
          setNotice('This Mac is already linked. Check the Dive menu on your Mac.')
          break
        case 'enroll':
          try {
            const result = await account('enroll')
            if (result.email !== email) throw Error()
            if (popup.current === source)
              source.postMessage({ type: 'grant', email, grant: result.grant }, local)
          } catch {
            if (popup.current === source) source.postMessage({ type: 'grant' }, local)
            setNotice('Couldn’t pair. Check your sign-in and try again.')
          }
          break
        case 'complete':
          popup.current = null
          setNotice('')
          refresh()
      }
    }
    window.addEventListener('message', receive)
    return () => {
      clearTimeout(timeout.current)
      popup.current = null
      window.removeEventListener('message', receive)
    }
  }, [email, refresh])

  function link() {
    setNotice('')
    if (demo) return dialog.current.showModal()
    if (popup.current && !popup.current.closed) {
      popup.current.focus()
      return
    }
    const approval =
      location.origin === 'https://tesladive.ai' ? '/link-computer#tesladive' : '/link-computer'
    popup.current = window.open(local + approval, '_blank', 'popup,width=540,height=620')
    if (!popup.current) return setNotice('Allow pop-ups to pair this Mac.')
    setNotice('Waiting for Tesla Dive on this Mac…')
    clearTimeout(timeout.current)
    timeout.current = setTimeout(
      () => setNotice('Open Tesla Dive on this Mac and connect it to this server.'),
      8000
    )
  }

  async function change(action, body) {
    try {
      await account(action, body)
      if (action.startsWith('logout')) {
        location.replace('/')
        return
      }
      setNotice('')
      await refresh()
    } catch (e) {
      setNotice(
        e.message === 'duplicate'
          ? 'Choose another name.'
          : 'Something went wrong. Please try again.'
      )
    }
  }
  useEffect(() => {
    if (connecting === null) return
    // Back/forward cache restores the dashboard exactly as it was during navigation.
    const reset = () => setConnecting(null)
    window.addEventListener('pageshow', reset)
    window.navigation?.addEventListener('navigateerror', reset)
    return () => {
      window.removeEventListener('pageshow', reset)
      window.navigation?.removeEventListener('navigateerror', reset)
    }
  }, [connecting])

  function connect(device) {
    if (connecting !== null) return
    if (demo) return setPlaying(device)
    setConnecting(device.id)
    // A single-use selection, never a credential. The viewer rechecks the signed-in device list.
    try {
      sessionStorage.setItem(
        'dive:view',
        JSON.stringify({ id: device.id, status: device.status, at: Date.now() })
      )
    } catch {
      setNotice('Allow site storage in this browser to connect.')
      setConnecting(null)
      return
    }
    location.assign('/stream')
  }
  const manage = demo || onMac
  return (
    <div className="workspace">
      <div className="bar">
        <a href="/" className="brand">
          <img src="/app/media/tesla-dive.svg" alt="" />
          Tesla Dive
        </a>
        <a
          href="https://github.com/douglac/tesladive/blob/main/docs/SELF_HOSTING.md"
          target="_blank"
          rel="noreferrer"
        >
          Setup guide ↗
        </a>
      </div>
      <div className="account-panel">
        <div className="account-tag">
          {demo ? 'Local preview' : user ? 'Signed in' : 'Tesla Dive'}
        </div>
        {user === undefined ? (
          <h1>Connecting…</h1>
        ) : user === null ? (
          <>
            <h1>Sign in</h1>
            <Pair />
          </>
        ) : (
          <>
            <h1>My computers</h1>
            <p>{email}</p>
            {!user.devices.length && (
              <div className="first-mac">
                <ComputerIcon />
                <strong>{manage ? 'Pair your first Mac' : 'No computers linked'}</strong>
                <span>
                  {manage
                    ? 'Open Tesla Dive on this Mac and select Connect to My Server.'
                    : 'Visit ' + location.host + '/app on your Mac to pair it.'}
                </span>
              </div>
            )}
            {user.devices.map((device) => (
              <div className="computer" key={device.id}>
                <ComputerIcon />
                <div>
                  <strong>{device.name}</strong>
                  <span data-state={device.status}>{labels[device.status] || 'Unavailable'}</span>
                </div>
                <button
                  className="action"
                  aria-busy={connecting === device.id}
                  aria-label={connecting === device.id ? 'Connecting to ' + device.name : undefined}
                  disabled={
                    connecting !== null ||
                    !!error ||
                    !['online', 'unlockable'].includes(device.status)
                  }
                  onClick={() => connect(device)}
                >
                  {device.status === 'unlockable' ? 'Unlock' : 'Connect'}
                </button>
                {manage && (
                  <button
                    className="unlink"
                    title="Unlink"
                    aria-label={'Unlink ' + device.name}
                    onClick={() => {
                      if (confirm('Unlink ' + device.name + ' and end its session?'))
                        change('remove', { id: device.id })
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {manage && (
              <button
                className={'link-mac ' + (!user.devices.length ? 'action' : '')}
                disabled={!!error}
                onClick={() => (user.devices.length ? dialog.current.showModal() : link())}
              >
                ＋ {user.devices.length ? 'Pair another Mac' : 'Pair this Mac'}
              </button>
            )}
            {!demo && <Vehicle key={email} enabled={!!user.fleet} />}
            <div className="session-actions">
              {!demo && <Security key={email} user={user} refresh={refresh} />}
              <button onClick={() => change('logout')}>Sign out</button>
              <button
                onClick={() => {
                  if (confirm('End all sessions and sign out everywhere?')) change('logout-all')
                }}
              >
                Sign out everywhere
              </button>
            </div>
            {!manage ? null : !demo ? (
              <dialog ref={dialog} className="add-mac" aria-labelledby="add-title">
                <img src="/app/media/tesla-dive-white.svg" width="46" height="36" alt="" />
                <h2 id="add-title">Pair another Mac</h2>
                <p>
                  On the Mac you want to add, open Tesla Dive, connect to this server and sign in at{' '}
                  <strong>{location.host}/app</strong> with this account.
                </p>
                <button
                  className="action"
                  onClick={() => {
                    dialog.current.close()
                    link()
                  }}
                >
                  Pair this Mac
                </button>
                <p className="approval-note">
                  Tesla Dive opens a local window on this Mac for approval.
                </p>
                <button className="dismiss" onClick={() => dialog.current.close()}>
                  Cancel
                </button>
              </dialog>
            ) : (
              <dialog ref={dialog}>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    const name = e.target.elements.computer.value.trim()
                    if (name) {
                      dialog.current.close()
                      change('add', { name })
                    }
                  }}
                >
                  <div className="account-tag">Local preview</div>
                  <h2>Link this Mac</h2>
                  <p>{email}</p>
                  <label>
                    Computer name
                    <input
                      name="computer"
                      maxLength={60}
                      required
                      pattern=".*\S.*"
                      defaultValue="MacBook Pro"
                    />
                  </label>
                  <button className="action">Link Mac</button>
                  <button type="button" onClick={() => dialog.current.close()}>
                    Cancel
                  </button>
                </form>
              </dialog>
            )}
          </>
        )}
        <div role="status">{error || notice}</div>
      </div>
      {demo && playing && (
        <div className="preview-screen">
          <iframe src="/demo" title="Demo desktop" />
          <div>
            {playing.name} · Preview <button onClick={() => setPlaying(null)}>End preview</button>
          </div>
        </div>
      )}
    </div>
  )
}
