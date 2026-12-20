// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createService } from '../server.js'

export const owner = 'viewer@example.test'

export async function setup(t, port, options = {}) {
  const base = 'http://127.0.0.1:' + port
  const inbox = new Map()
  let advance = 0
  const service = createService({
    port,
    clock: () => Date.now() + advance,
    send: async (email, code) => inbox.set(email, code),
    ...options,
  })
  // Cut real loopback TCP connections without sending a WebSocket close frame.
  // Browser test profiles and the machine's network settings remain untouched.
  const sockets = new Map()
  service.prependListener('upgrade', (request, socket) => sockets.set(request.url, socket))
  function interrupt(path) {
    const socket = sockets.get(path)
    assert.ok(socket && !socket.destroyed, 'Expected an active socket on ' + path)
    socket.destroy()
  }
  service.listen(port, '127.0.0.1')
  t.after(() => service.close())
  await Promise.all([
    once(service, 'listening'),
    service.tunnel && once(service.tunnel, 'listening'),
  ])
  const admin = async (action, available) => {
    const headers = { Origin: base, 'X-Dive': 'local' }
    if (available) headers['X-Dive-Availability'] = available
    return (await fetch(base + '/' + action, { method: 'POST', headers })).json()
  }
  async function login(page, email = owner) {
    await page.goto(options.publicOrigin || base)
    await page.fill('#email', email)
    await page.click('#login .primary')
    await page.waitForSelector('#code')
    const code = inbox.get(email)
    assert.ok(code && /^\d{6}$/.test(code), 'The server must send a code')
    await page.fill('#code', code)
    await page.click('#verify .primary')
    await page.waitForSelector('#dashboard')
  }
  function presence() {
    const poll = () => admin('state', 'online').catch(() => {})
    poll()
    const timer = setInterval(poll, 500)
    t.after(() => clearInterval(timer))
  }
  return {
    base,
    admin,
    login,
    service,
    inbox,
    presence,
    interrupt,
    advance: (ms) => (advance += ms),
  }
}

export async function link(page, name = 'Test Mac') {
  const opened = page.waitForEvent('popup', { timeout: 8000 })
  await page.click('#link')
  const popup = await opened
  popup.setDefaultTimeout(8000)
  await popup.waitForSelector('#computerName')
  assert.equal(new URL(popup.url()).pathname, '/link-computer')
  assert.equal(await popup.textContent('#heading'), 'Link this Mac')
  await popup.fill('#computerName', name)
  await popup.click('#enrollment .primary')
  await page.getByText(name, { exact: true }).waitFor()
}

export async function join(page) {
  await page.waitForFunction(() => document.querySelector('.computer .primary')?.disabled === false)
  await page.tap('.computer .primary')
}
