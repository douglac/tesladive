// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { computerPassword } from '../computer-password.js'
import { passwordPacket } from '../web/access.js'
import { testDirectory } from './temp.js'
import { setup, link, join } from './support.js'
import { installBridge } from './fixture.js'

test('local verifier, one-use channel, persistent throttle, rotation and removal', async (t) => {
  const dir = testDirectory(t),
    file = dir + '/access.key'
  let now = Date.now()
  const load = () => computerPassword(dir, () => now)
  let gate = load()
  const password = randomUUID()
  assert.equal(gate.enabled, false)
  await assert.rejects(gate.settings({ action: 'save', password }))
  await gate.settings({ action: 'open' })
  await assert.rejects(gate.settings({ action: 'save', password: 'short' }))
  await gate.settings({ action: 'save', password })
  await gate.settings({ action: 'close' })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!readFileSync(file, 'utf8').includes(password))
  let entry = { channel: randomUUID() }
  const packet = await passwordPacket(await gate.challenge(entry), entry.channel, password)
  assert.equal(await gate.answer(entry, packet), true)
  assert.equal(await gate.answer(entry, packet), false)
  entry = { channel: randomUUID() }
  await gate.challenge(entry)
  await assert.rejects(gate.answer(entry, packet))
  for (let n = 0; n < 4; n++) {
    gate = load()
    const bad = await passwordPacket(await gate.challenge(entry), entry.channel, randomUUID())
    assert.equal(await gate.answer(entry, bad), false)
  }
  gate = load()
  assert.equal(gate.limited, true)
  now += 300001
  assert.equal(gate.limited, false)
  await gate.settings({ action: 'open' })
  await assert.rejects(gate.settings({ action: 'remove', current: randomUUID() }))
  const next = randomUUID()
  await gate.settings({ action: 'save', current: password, password: next })
  await assert.rejects(gate.settings({ action: 'remove', current: password }))
  await gate.settings({ action: 'remove', current: next })
  assert.equal(load().enabled, false)
  writeFileSync(file, '{}', { mode: 0o600 })
  assert.throws(load)
})

test('Mac requires password before capture, including raw sockets and new connections', async (t) => {
  const menuKey = randomUUID(),
    password = randomUUID()
  const { base, admin, login, advance, interrupt } = await setup(t, 14952, {
    menuKey,
    allowRelay: true,
    dir: testDirectory(t),
  })
  const local = async (body, key = menuKey) =>
    fetch(base + '/computer-password', {
      method: 'POST',
      headers: {
        Origin: base,
        'X-Dive': 'local',
        'X-Dive-Menu': key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  assert.equal((await local({ action: 'open' }, randomUUID())).status, 404)
  assert.equal((await local({ action: 'open' })).status, 200)
  assert.equal((await local({ action: 'save', password })).status, 200)
  assert.equal((await local({ action: 'close' })).status, 200)
  const poll = () =>
    fetch(base + '/state', {
      method: 'POST',
      headers: {
        Origin: base,
        'X-Dive': 'local',
        'X-Dive-Menu': menuKey,
        'X-Dive-Availability': 'online',
      },
    })
  await poll()
  const timer = setInterval(() => poll().catch(() => {}), 400)
  t.after(() => clearInterval(timer))
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  t.after(() => browser.close())
  const mac = await browser.newPage(),
    car = await browser.newPage({ hasTouch: true })
  car.setDefaultTimeout(8000)
  await mac.addInitScript(installBridge, 'stream')
  await login(mac)
  await link(mac)
  await login(car)
  const raw = () =>
    car.evaluate(async () => {
      const { devices } = await (
        await fetch('/api/me', {
          method: 'POST',
          headers: { 'X-Dive': 'account', 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).json()
      return new Promise((resolve) => {
        const socket = new WebSocket('ws://' + location.host + '/link')
        socket.onopen = () =>
          socket.send(JSON.stringify({ id: devices[0].id, previous: 'fake', accepted: true }))
        socket.onmessage = (e) => {
          const m = JSON.parse(e.data)
          if (m.type === 'password') socket.send(new Uint8Array(100))
        }
        socket.onclose = (e) => resolve(e.code)
      })
    })
  assert.equal((await local({ action: 'open' })).status, 200)
  assert.equal(await raw(), 1000)
  assert.ok(!(await admin('capture')).token)
  assert.equal((await local({ action: 'close' })).status, 200)
  for (let i = 0; i < 5; i++) {
    await raw()
    assert.ok(!(await admin('capture')).token)
  }
  assert.equal(await raw(), 4015)
  advance(300001)
  await poll()
  await car.evaluate(() => {
    window.RTCPeerConnection = undefined
  })
  await join(car)
  await car.waitForSelector('#accessPassword')
  assert.equal((await admin('state')).status, 'checking')
  assert.equal(await car.isVisible('#mic'), false)
  const micRequested = await car.evaluate(async () => {
    let called = false
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        called = true
        throw Error()
      },
    })
    await document.getElementById('mic').onclick()
    return called
  })
  assert.equal(micRequested, false)
  assert.equal((await local({ action: 'open' })).status, 409)
  assert.ok(!(await admin('capture')).token)
  const refused = await mac.evaluate(
    () =>
      new Promise((resolve) => {
        const socket = new WebSocket('ws://' + location.host + '/host')
        socket.onclose = (event) => resolve(event.code)
      })
  )
  assert.equal(refused, 4003)
  await car.fill('#accessPassword', randomUUID())
  await car.click('#accessForm button')
  await car.getByText(/Incorrect password/).waitFor()
  assert.equal(await car.inputValue('#accessPassword'), '')
  assert.ok(!(await admin('capture')).token)
  await car.fill('#accessPassword', password)
  await car.click('#accessForm button')
  await car.getByText('Waiting for the Mac app.').waitFor()
  assert.ok((await admin('capture')).token)
  await mac.goto(base + '/mac')
  await car.waitForSelector('#live')
  await car.waitForFunction(() =>
    document.querySelector('#stats').textContent.includes('Relay · E2EE')
  )
  assert.equal(await mac.evaluate(() => window.captures), 1)
  interrupt('/link')
  await car.waitForSelector('#accessPassword')
  assert.equal(await car.inputValue('#accessPassword'), '')
  assert.ok(!(await admin('capture')).token)
  await car.reload()
  await car.evaluate(() => {
    window.RTCPeerConnection = undefined
  })
  await join(car)
  await car.waitForSelector('#accessPassword')
  assert.ok(!(await admin('capture')).token)
})
