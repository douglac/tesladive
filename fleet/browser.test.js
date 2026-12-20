// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fleet } from './index.js'

test('car choice is per browser, commands need a live confirmation for that same binding', async () => {
  const user = { owner: 'test' }
  const record = { browsers: {} }
  const first = randomUUID(),
    second = randomUUID()
  const viewer = { browser: first }
  const current = () => viewer
  const changes = []
  const service = fleet((owner, run) => run(record), {
    commands: true,
    authorize: (state) => state,
    token: async () => ({ access: 'fake', expires: Date.now() + 3600000 }),
    list: async () => [
      { name: 'A', vin: '1' },
      { name: 'B', vin: '2' },
    ],
    battery: async (_, vin) => (vin === '1' ? 40 : 55),
    temperature: async (_, vin, degrees) => {
      changes.push({ vin, degrees })
      return true
    },
  })
  const call = (action, data = {}) =>
    service.account(user, { action, browser: first, ...data }, current)
  const state = (await call('authorize')).url
  await assert.rejects(call('callback', { state, browser: second, code: 'test' }))
  const { vehicles } = await call('callback', { state, code: 'test' })
  const [a, b] = vehicles
  assert.ok(!a.vin)
  const read = () => service.tool(user, { action: 'battery' }, current)
  await assert.rejects(read())
  await call('select', { id: a.id })
  await call('select', { browser: second, id: b.id })
  assert.equal((await read()).batteryPercent, 40)
  viewer.browser = second
  assert.equal((await read()).batteryPercent, 55)
  const set = async (change) => {
    const request = service.tool(user, { action: 'temperature', degrees: 21 }, current)
    await new Promise((done) => setImmediate(done))
    const { id } = await call('pending')
    assert.ok(id)
    if (change) await call('select', { browser: second, id: a.id })
    await call('answer', { id, allow: true })
    return request
  }
  await assert.rejects(set(true))
  assert.equal(changes.length, 0)
  await set(false)
  assert.deepEqual(changes, [{ vin: '1', degrees: 21 }])
  await assert.rejects(service.tool(user, { action: 'battery' }, () => null))
})
