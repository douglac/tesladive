// SPDX-License-Identifier: GPL-3.0-only
import { localScreenSharing } from './screen-login.js'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createService } from './server.js'
import { resend } from './resend.js'
import { launchOptions } from './config.js'
import { maintainFixedTunnel, waitForOrigin } from './tunnel.js'

const args = process.argv.slice(2)
const { key, from, ...options } = launchOptions(args)
const { quick, serverOnly, port = 4765 } = options
const named = args.includes('--fixed')
const send = resend(key, from)
for (const name of ['RESEND_API_KEY', 'RESEND_FROM', 'DIVE_EMAILS', 'DIVE_LINK_KEY'])
  delete process.env[name]
const menuKey =
  args.includes('--managed') && !serverOnly ? process.env.DIVE_MENU_SESSION : undefined
delete process.env.DIVE_MENU_SESSION
let tunnel, menu
const fleet =
  args.includes('--server') && process.env.DIVE_FLEET_ENABLED === '1'
    ? (await import('./fleet/index.js')).configure(process.env)
    : undefined
const serveWeb = ['--server', '--self-host', '--local', '--quick'].some((mode) =>
  args.includes(mode)
)
  ? await (await import('./dashboard.js')).dashboard()
  : undefined
const server = createService({
  serveWeb,
  fleet,
  ...options,
  send,
  menuKey,
  openScreenSharing: localScreenSharing,
  originReady: () => !named || tunnel?.connected === true,
})
function stop(code = 0) {
  menu?.kill()
  tunnel?.kill()
  process.exit(code)
}
if (args.includes('--managed')) {
  const parent = process.ppid
  setInterval(() => {
    if (process.ppid !== parent) stop()
  }, 1000).unref()
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => stop())
process.on('exit', () => {
  menu?.kill()
  tunnel?.kill()
})

const host =
  serverOnly && args.includes('--server') && process.env.DIVE_CONTAINER === '1'
    ? '0.0.0.0'
    : '127.0.0.1'
server.listen(port, host)
await Promise.all([once(server, 'listening'), server.tunnel && once(server.tunnel, 'listening')])
// Claim the local ports before publishing a route to either one.
if (named) {
  tunnel = maintainFixedTunnel()
  console.log('Viewer URL', await tunnel.ready)
} else if (quick) {
  tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:4766'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const origin = await waitForOrigin(tunnel, false)
  tunnel.once('exit', () => {
    console.error('Tunnel closed.')
    stop(1)
  })
  server.publish(origin)
  console.log('Viewer URL', origin)
}
if (serverOnly) console.log('Listening on ' + host + ':' + port + ' for ' + options.publicOrigin)
else if (!args.includes('--no-menu')) {
  menu = spawn('./artifacts/Tesla Dive.app/Contents/MacOS/TeslaDive', ['--attached'], {
    stdio: 'inherit',
  })
  menu.once('exit', (code) => stop(code || 0))
}
