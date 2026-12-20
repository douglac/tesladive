// SPDX-License-Identifier: GPL-3.0-only
// The local walkthrough has no backend, auth cookie or access to the real viewer.
export function preview() {
  return (
    process.env.NEXT_PUBLIC_DIVE_PREVIEW === '1' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  )
}
export async function account(action, body = {}) {
  if (preview()) return demo(action, body)
  const response = await fetch('/api/' + action, {
    method: 'POST',
    // WebKit otherwise sends Origin: null under the site's no-referrer policy.
    referrerPolicy: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Dive': 'account' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}
function demo(action, body) {
  const key = 'dive:demo'
  if (action === 'request') return { request: 'preview' }
  if (action === 'verify') {
    if (body.code !== '123456') throw Error('code')
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, '[]')
    return { ok: true }
  }
  const devices = JSON.parse(sessionStorage.getItem(key))
  if (!devices) throw Error('login')
  if (action === 'me') return { email: 'driver@example.test', devices }
  if (action === 'add') {
    if (devices.some((d) => d.name === body.name)) throw Error('duplicate')
    devices.push({ id: crypto.randomUUID(), name: body.name, status: 'online' })
    sessionStorage.setItem(key, JSON.stringify(devices))
  } else if (action === 'remove')
    sessionStorage.setItem(key, JSON.stringify(devices.filter((d) => d.id !== body.id)))
  else if (action === 'logout' || action === 'logout-all') sessionStorage.removeItem(key)
  else throw Error('unsupported')
  return { ok: true }
}
