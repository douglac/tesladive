// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { interrupted, recovery, transient } from '../web/reconnect.js'

test('only transport failures trigger automatic recovery', () => {
  for (const code of [1001, 1005, 1006, 1011, 1012, 1013, 1014, 1015, interrupted])
    assert.equal(transient(code), true)
  for (const code of [1000, 1002, 1008, 4001, 4002, 4003, 4004, 4011, 4012, 4013])
    assert.equal(transient(code), false)
})

test('retry delays are capped, not attempts, and only one probe can run at a time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let lookups = 0,
    ready = 0,
    available = false
  const loop = recovery({
    lookup() {
      lookups++
      if (available) return 'online'
      if (lookups % 2) throw Error('unreachable')
      return 'offline'
    },
    waiting(status) {
      assert.equal(status, lookups % 2 ? 'network' : 'offline')
    },
    ready: () => ready++,
    denied: assert.fail,
  })
  loop.start()
  loop.start()
  const delays = [500, 1000, 2000, 4000, 8000, ...Array(3600).fill(10000)]
  for (const [i, ms] of delays.entries()) {
    t.mock.timers.tick(ms - 1)
    assert.equal(lookups, i)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(lookups, i + 1)
  }
  assert.equal(ready, 0)
  available = true
  loop.wake()
  loop.wake()
  await setImmediate()
  assert.equal(ready, 1)
  loop.reset()
  loop.start()
  t.mock.timers.tick(500)
  await setImmediate()
  assert.equal(ready, 2)
})

test('a stalled probe times out and cancellation ignores late success', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = []
  const results = []
  const loop = recovery({
    lookup(signal) {
      return new Promise((resolve, reject) => {
        pending.push({ resolve, signal })
        if (pending.length === 1) signal.addEventListener('abort', () => reject(Error('timeout')))
      })
    },
    waiting: (state) => results.push(state),
    ready: () => results.push('ready'),
    denied: assert.fail,
  })
  loop.start()
  loop.wake()
  loop.wake()
  loop.start()
  assert.equal(pending.length, 1)
  t.mock.timers.tick(8000)
  await setImmediate()
  assert.deepEqual(results, ['network'])
  t.mock.timers.tick(1000)
  assert.equal(pending.length, 2)
  loop.cancel()
  assert.equal(pending[1].signal.aborted, true)
  pending[1].resolve('online')
  await setImmediate()
  t.mock.timers.tick(60000)
  assert.deepEqual(results, ['network'])
  assert.equal(pending.length, 2)
})

test('sign-out or an unlinked computer ends recovery without another attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const status of ['login', 'unlinked']) {
    const results = []
    const loop = recovery({
      lookup() {
        if (status === 'login') throw Error('login')
        return status
      },
      waiting: assert.fail,
      ready: assert.fail,
      denied: (reason) => results.push(reason),
    })
    loop.start()
    t.mock.timers.tick(500)
    await setImmediate()
    loop.wake()
    t.mock.timers.tick(60000)
    assert.deepEqual(results, [status])
  }
})
