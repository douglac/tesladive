// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { execFileSync } from 'node:child_process'
import { setImmediate } from 'node:timers/promises'
import { fixed, maintainFixedTunnel, waitForOrigin } from '../tunnel.js'

function connector() {
  return Object.assign(new EventEmitter(), { stderr: new PassThrough() })
}

test('the fixed tunnel waits for registration and ignores URLs in logs', async () => {
  const child = connector()
  const ready = waitForOrigin(child, true)
  child.stderr.write('https://other-address.trycloudflare.com\n')
  child.stderr.write('INF Registered tunnel con')
  child.stderr.write('nection connIndex=0\n')
  assert.equal(await ready, fixed.publicOrigin)
  assert.equal(child.stderr.listenerCount('data'), 0)
  assert.equal(child.listenerCount('exit'), 0)
})

test('the quick tunnel accepts its own URL', async () => {
  const child = connector()
  const ready = waitForOrigin(child, false)
  child.stderr.write('https://example.invalid\n  https://example-1.trycloud')
  child.stderr.write('flare.com  \n')
  assert.equal(await ready, 'https://example-1.trycloudflare.com')
})

test('connector failure before registration stops startup', async () => {
  for (const event of ['exit', 'error']) {
    const child = connector()
    const ready = waitForOrigin(child, true)
    child.emit(event, event === 'exit' ? 1 : new Error('internal error'))
    await assert.rejects(ready, /Unable to start the tunnel/)
    assert.equal(child.stderr.listenerCount('data'), 0)
  }
})

test('a registered fixed connector can recover repeatedly without restarting the hub', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const children = []
  const tunnel = maintainFixedTunnel(() => {
    const child = connector()
    child.kill = () => child.emit('exit', 0)
    children.push(child)
    return child
  })
  children[0].stderr.write('Registered tunnel connection')
  assert.equal(await tunnel.ready, fixed.publicOrigin)
  assert.equal(tunnel.connected, true)
  children[0].emit('exit', 1)
  assert.equal(tunnel.connected, false)
  for (const [index, delay] of [1000, 2000, 4000, 8000, 10000, 10000].entries()) {
    t.mock.timers.tick(delay - 1)
    assert.equal(children.length, index + 1)
    t.mock.timers.tick(1)
    assert.equal(children.length, index + 2)
    children.at(-1).emit('exit', 1)
    await setImmediate()
  }
  t.mock.timers.tick(10000)
  const connected = children.at(-1)
  connected.stderr.write('Registered tunnel connection')
  await setImmediate()
  assert.equal(tunnel.connected, true)
  const count = children.length
  connected.emit('exit', 1)
  t.mock.timers.tick(1000)
  assert.equal(children.length, count + 1)
  t.mock.timers.tick(45000)
  await setImmediate()
  assert.equal(tunnel.connected, false)
  tunnel.kill()
  t.mock.timers.tick(60000)
  assert.equal(children.length, count + 1)
})

test('quitting stops the fixed connector even if its exit event fires immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let starts = 0,
    stops = 0
  const child = connector()
  child.kill = () => {
    stops++
    child.emit('exit', 0)
  }
  const tunnel = maintainFixedTunnel(() => {
    starts++
    return child
  })
  child.stderr.write('Registered tunnel connection')
  await tunnel.ready
  tunnel.kill()
  tunnel.kill()
  t.mock.timers.tick(60000)
  assert.deepEqual([starts, stops], [1, 1])
  assert.equal(tunnel.connected, false)
})

test('the example connector forwards only the chosen self-hosted domain', (t) => {
  const ingress = (...args) =>
    execFileSync(
      'cloudflared',
      ['tunnel', '--config', 'deploy/cloudflared.example.yml', 'ingress', ...args],
      {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
  try {
    ingress('validate')
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('cloudflared is not installed')
    throw e
  }
  for (const path of ['/', '/link']) {
    const match = ingress('rule', 'https://dive.example.com' + path)
    assert.ok(match.includes('service: http://127.0.0.1:' + 4766 + '\n'))
  }
  for (const host of ['stateroom.build', 'api.stateroom.build', 'outro.example']) {
    assert.match(ingress('rule', 'https://' + host + '/'), /service: http_status:404/)
  }
})
