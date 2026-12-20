// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from 'node:child_process'
import { readFileSync, lstatSync } from 'node:fs'
import { resolve } from 'node:path'

export const fixed = { publicOrigin: 'https://dive.stateroom.build', tunnelPort: 4767 }

// Keep the key in the private cloudflared file and pass only the ID as an argument.
export function startFixedTunnel() {
  const file = resolve('.tunnel/tesla-dive.json')
  let id
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.mode & 0o077) throw Error()
    id = JSON.parse(readFileSync(file, 'utf8')).TunnelID
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw Error()
  } catch {
    throw Error('Check the Tesla Dive tunnel credential file and its permissions (600).')
  }
  return spawn(
    'cloudflared',
    [
      'tunnel',
      '--config',
      resolve('.tunnel/cloudflared.yml'),
      '--no-autoupdate',
      'run',
      '--credentials-file',
      file,
      id,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
}

// Start the menu and test after the connector registers its first connection.
export function waitForOrigin(child, named) {
  return new Promise((resolve, reject) => {
    let tail = ''
    const timer = setTimeout(() => finish(), 45000)
    const failed = () => finish()
    function finish(origin) {
      clearTimeout(timer)
      child.off('error', failed)
      child.off('exit', failed)
      child.stderr.off('data', read)
      child.stderr.resume()
      if (origin) resolve(origin)
      else reject(Error('Unable to start the tunnel. Check cloudflared and your network.'))
    }
    function read(chunk) {
      tail = (tail + chunk).slice(-4096)
      if (named) {
        if (tail.includes('Registered tunnel connection')) finish(fixed.publicOrigin)
        return
      }
      const link = tail.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)
      if (link) finish(link[0])
    }
    child.once('error', failed)
    child.once('exit', failed)
    child.stderr.on('data', read)
  })
}

// Once the fixed hostname has registered, replacing its connector must not
// tear down the hub, invalidate every login or launch a second connector.
// Quick tunnels get a new origin on restart and cannot use this path.
export function maintainFixedTunnel(spawnConnector = startFixedTunnel) {
  let current,
    timer,
    registered = false,
    connected = false,
    stopped = false,
    delay = 1000
  function retry() {
    if (stopped || current || timer || !registered) return
    timer = setTimeout(async () => {
      timer = undefined
      try {
        await connect()
      } catch {
        retry()
      }
    }, delay)
    delay = Math.min(delay * 2, 10000)
  }
  async function connect() {
    const child = spawnConnector()
    current = child
    function closed() {
      if (current !== child) return
      current = undefined
      connected = false
      retry()
    }
    child.once('exit', closed)
    child.once('error', closed)
    try {
      const origin = await waitForOrigin(child, true)
      if (current !== child || stopped) throw Error('Tunnel stopped before registration.')
      registered = connected = true
      delay = 1000
      return origin
    } catch (error) {
      // A timed-out process may still be alive. Its exit handler owns retry.
      if (current === child && !stopped) child.kill()
      throw error
    }
  }
  return {
    ready: connect(),
    get connected() {
      return connected
    },
    kill() {
      if (stopped) return
      stopped = true
      connected = false
      clearTimeout(timer)
      current?.kill()
    },
  }
}
