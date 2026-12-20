// SPDX-License-Identifier: GPL-3.0-only
// Optional live site check. No sign-in or email delivery.
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { fixed } from '../tunnel.js'
import { checkOrigin } from '../server.js'

const site = process.env.DIVE_SERVER_URL || fixed.publicOrigin
checkOrigin(site)
async function check(path, expected) {
  const response = await fetch(site + path, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  })
  if (response.status !== expected) {
    await response.body?.cancel()
    throw Error(path + ' returned HTTP ' + response.status + ' instead of ' + expected)
  }
  if (path === '/') {
    const html = await response.text()
    if (
      !html.includes('data-role="car"') ||
      !html.includes('<title>Tesla Dive</title>') ||
      !html.includes('id="email"') ||
      html.includes('id="hash"')
    )
      throw Error('The response is not the Tesla Dive viewer')
  } else await response.body?.cancel()
}

async function verifyLoginRequired() {
  const start = Date.now()
  const ws = new WebSocket(site.replace('https:', 'wss:') + '/link', {
    origin: site,
    handshakeTimeout: 9000,
  })
  ws.on('error', () => {}) // Closing an incomplete connection can also emit an error.
  try {
    const [, response] = await once(ws, 'unexpected-response', {
      signal: AbortSignal.timeout(10000),
    })
    response.resume()
    if (response.statusCode !== 401) throw Error('Unexpected WebSocket response')
    console.log('Unauthenticated WebSocket rejected in ' + (Date.now() - start) + ' ms.')
  } finally {
    ws.terminate()
  }
}

let step = 'DNS'
try {
  await lookup(new URL(site).hostname)
  console.log('DNS resolution succeeded on this network.')
  step = 'HTTPS'
  await check('/', 200)
  console.log('Sign-in form available over HTTPS.')
  step = 'isolation'
  await Promise.all(
    [
      '/mac',
      '/state',
      '/host',
      '/click',
      '/link-computer',
      '/vincular',
      '/.env',
      '/.tunnel/tesla-dive.json',
      '/.access.json',
      '/.dive/deliveries.json',
      '/.dive/devices.json',
      '/.dive/computer.json',
      '/.dive/computer.key',
      '/.dive/screen-login-attempts.json',
      '/link-key.js',
      '/mac-auth.js',
      '/prepare',
    ].map((path) => check(path, 404))
  )
  console.log('Private routes are inaccessible at the public address.')
  step = 'WebSocket'
  await verifyLoginRequired()
  console.log('Connection closed before authentication. No capture started.')
} catch (error) {
  console.error(
    'Check failed at ' + step + ' — ' + (error.cause?.code || error.code || error.message)
  )
  process.exitCode = 1
}
