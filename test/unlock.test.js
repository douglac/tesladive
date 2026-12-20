// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  getDiffieHellman,
  randomUUID,
  randomBytes,
  createHash,
  createDecipheriv,
} from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { Duplex } from 'node:stream'
import { chromium } from 'playwright-core'
import { installBridge } from './fixture.js'
import { setup, link } from './support.js'
import { testDirectory } from './temp.js'

async function waitFor(assertion) {
  const deadline = Date.now() + 3000
  for (;;) {
    try {
      return assertion()
    } catch (error) {
      if (Date.now() >= deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

const requestAnotherView = (page, id, unlock) =>
  page.evaluate(
    ({ id, unlock }) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket('ws://' + location.host + '/link')
        ws.onopen = () => ws.send(JSON.stringify({ id, unlock }))
        ws.onmessage = () => {
          ws.close()
          reject(Error('Unexpected session'))
        }
        ws.onclose = (e) => resolve(e.code)
      }),
    { id, unlock }
  )

// A synthetic Apple peer. Verify the helper's interoperability using fresh
// random test fields. No local Apple account, display, or TCP 5900 is used.
function fixture(accept, expected) {
  const group = getDiffieHellman('modp14')
  const publicKey = group.generateKeys()
  const header = Buffer.alloc(4)
  header.writeUInt16BE(2, 0)
  header.writeUInt16BE(publicKey.length, 2)
  const replies = [
    Buffer.from([2, 1, 30]),
    Buffer.concat([header, group.getPrime(), publicKey]),
    Buffer.from([0, 0, 0, accept ? 0 : 1]),
    Buffer.from([
      4, 0, 2, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 4, 84, 101, 115,
      116,
    ]),
  ]
  let step = 0,
    drew = false
  const socket = new Duplex({
    read() {},
    write(data, encoding, done) {
      if (step === 0) assert.ok(data.equals(Buffer.from('RFB 003.008\n')))
      if (step === 1) assert.deepEqual([...data], [30])
      if (step === 2) {
        assert.equal(data.length, 128 + publicKey.length)
        const shared = group.computeSecret(data.subarray(128))
        const key = createHash('md5').update(shared).digest()
        const cipher = createDecipheriv('aes-128-ecb', key, null).setAutoPadding(false)
        const plain = Buffer.concat([cipher.update(data.subarray(0, 128)), cipher.final()])
        for (const start of [0, 64]) {
          const end = expected.indexOf(0, start) + 1
          assert.ok(
            plain.subarray(start, end).equals(expected.subarray(start, end)),
            'Unexpected login fields'
          )
        }
        plain.fill(0)
      }
      if (step === 3) assert.deepEqual([...data], [1])
      if (step >= 4 && data[0] === 4) socket.keyEvents++
      if (step >= 4 && data[0] === 5) socket.pointers.push([...data])
      if (step >= 4 && data[0] === 3 && !drew) {
        drew = true
        socket.drew = true
        const rect = Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 4, 0, 2, 0, 0, 0, 0, 0])
        this.push(Buffer.concat([rect, Buffer.alloc(1024 * 512 * 4, 79)]))
      }
      if (step === 3) {
        this.push(replies[step].subarray(0, 3))
        this.push(replies[step++].subarray(3))
      } else if (step < 3) this.push(replies[step++])
      done()
    },
  })
  socket.keyEvents = 0
  socket.pointers = []
  socket.push(Buffer.from('RFB 003.'))
  socket.push(Buffer.from('889\n'))
  return socket
}

async function localHelper(menuKey, fields, native) {
  const input = Buffer.concat([Buffer.from(menuKey), fields])
  const child = native
    ? spawn(native.binary, [process.execPath, native.runtime], { env: {}, stdio: 'pipe' })
    : spawn(process.execPath, ['--no-addons', 'mac-auth.js', '--verify-local'], {
        env: {},
        stdio: 'pipe',
      })
  let output = 0
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => (output += chunk.length))
  const result = once(child, 'close')
  child.stdin.end(input)
  const [code] = await result
  input.fill(0)
  assert.equal(output, 0, 'The login helper must stay silent')
  return code
}

async function ready(t, { accept = true, password, remote = false, autoPrepare = true } = {}) {
  const hub = remote ? await setup(t, 14888, { linkPort: 14887 }) : null
  const menuKey = randomUUID()
  const peers = []
  const fields = randomBytes(128)
  fields.write('test\0', 0)
  fields.write(randomUUID() + '\0', 64)
  t.after(() => fields.fill(0))
  const service = await setup(t, 14887, {
    menuKey,
    remoteHub: hub?.base,
    dir: testDirectory(t),
    deviceName: 'Synthetic Mac',
    openScreenSharing() {
      const peer = fixture(accept, fields)
      peers.push(peer)
      return peer
    },
  })
  const { login } = hub || service
  const { base, admin } = service
  let state = 'online',
    clicks = false
  const poll = async (value = state, enabled = clicks) => {
    state = value
    clicks = enabled
    const res = await fetch(base + '/state', {
      method: 'POST',
      headers: {
        Origin: base,
        'X-Dive': 'local',
        'X-Dive-Menu': menuKey,
        'X-Dive-Availability': value,
        'X-Dive-Prepare': value === 'locked' ? 'off' : 'on',
        'X-Dive-Clicks': clicks ? 'on' : 'off',
      },
    })
    return res.json()
  }
  const timer = setInterval(() => poll().catch(() => {}), 500)
  t.after(() => clearInterval(timer))
  await poll()
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--mute-audio',
      '--disable-background-networking',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  })
  t.after(() => browser.close())
  const mac = await browser.newPage()
  const car = await browser.newPage({ hasTouch: true, viewport: { width: 1180, height: 660 } })
  const errors = []
  car.setDefaultTimeout(8000)
  car.on('pageerror', (e) => errors.push(e.name))
  car.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/novnc/')) errors.push(r.status())
  })
  await mac.addInitScript(installBridge, 'unlock')
  await login(mac)
  await link(mac)
  if (password) {
    for (const action of ['open', 'save', 'close']) {
      const response = await fetch(base + '/computer-password', {
        method: 'POST',
        headers: {
          Origin: base,
          'X-Dive': 'local',
          'X-Dive-Menu': menuKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action, password: action === 'save' ? password : undefined }),
      })
      assert.equal(response.status, 200)
    }
  }
  const prepare = async () => {
    await poll('online')
    const code = await localHelper(menuKey, fields)
    assert.equal(code, accept ? 0 : 2)
    assert.equal((await admin('state')).prepared, accept)
    assert.equal(peers.at(-1).keyEvents, 0)
    assert.ok(!peers.at(-1).drew)
    await poll('unlockable')
  }
  if (autoPrepare) await prepare()
  await login(car)
  if (accept && autoPrepare) {
    assert.equal((await admin('state', 'online')).availability, 'unlockable')
    await car.locator('.computer .unlockable').waitFor()
  }
  const button = car.getByRole('button', { name: 'Unlock', exact: true })
  const id = await car.evaluate(
    async () => (await (await import('/login.js')).api('/api/me')).devices[0].id
  )
  const begin = async () => {
    await car.locator('.computer .unlockable').waitFor()
    await button.tap()
    if (password) {
      await car.waitForSelector('#accessPassword')
      assert.equal((await admin('state')).status, 'checking')
      assert.equal((await admin('capture')).error, 'offline')
      assert.equal(await car.isVisible('#loginScreen'), false)
      assert.ok(!peers[0].drew)
      await car.fill('#accessPassword', password)
      await car.tap('#accessForm button')
    }
    await car.waitForSelector('#loginScreen:not([hidden]),#retry:not([hidden])')
    assert.equal(await car.locator('#macLogin,#macUser,#macPassword').count(), 0)
    assert.equal(await car.isVisible('#loginScreen'), true, await car.textContent('#hint'))
    await waitFor(() => assert.equal(peers.at(-1).drew, true))
  }
  return {
    id,
    begin,
    prepare,
    fields,
    mac,
    car,
    poll,
    menuKey,
    peers,
    errors,
    ...service,
    login,
    browser,
    stopPoll: () => clearInterval(timer),
  }
}

test('the Swift menu passes fields to the isolated packaged helper without showing UI', async (t) => {
  const dir = resolve(testDirectory(t))
  const binary = dir + '/check-remote-unlock'
  execFileSync('swiftc', ['mac/RemoteUnlock.swift', 'test/RemoteUnlockTests.swift', '-o', binary])
  execFileSync(process.execPath, ['scripts/bundle.js', dir + '/runtime'])
  const { fields, menuKey, peers, poll, admin, car, begin } = await ready(t, { autoPrepare: false })
  await poll('online')
  assert.equal(await localHelper(menuKey, fields, { binary, runtime: dir + '/runtime/mac.js' }), 0)
  assert.equal((await admin('state')).prepared, true)
  assert.ok(!peers[0].drew)
  await poll('unlockable')
  await car.reload()
  await begin()
  assert.equal(peers[0].keyEvents, 0)
  await car.tap('#stop')
  await waitFor(() => assert.equal(peers[0].destroyed, true))
})

test('noVNC on a locked device hands off to Dive only after Apple login and native unlock', async (t) => {
  const password = randomUUID()
  const { begin, mac, car, poll, peers, errors, admin, base, menuKey } = await ready(t, {
    remote: true,
    password,
  })
  let cleartext = false
  let links = 0
  const channels = new Set()
  car.on('websocket', (ws) => {
    if (ws.url().endsWith('/link')) links++
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('{')) {
        const msg = JSON.parse(payload)
        if (msg.type === 'requested') channels.add(msg.channel)
      }
    })
    const inspect = ({ payload }) => {
      if (
        payload.includes(password) ||
        payload.includes('RFB 003.') ||
        payload.includes('tester') ||
        payload.includes('"type":"click"')
      )
        cleartext = true
    }
    ws.on('framesent', inspect)
    ws.on('framereceived', inspect)
  })
  await begin()
  assert.equal((await admin('state')).status, 'unlocking')
  assert.equal((await admin('capture')).error, 'offline')
  assert.equal(await mac.evaluate(() => window.captures), 0)
  await car.screenshot({ path: 'artifacts/login-synthetic.png' })
  await car.waitForSelector('#loginScreen:not([hidden]),#retry:not([hidden])')
  assert.equal(await car.isVisible('#loginScreen'), true, await car.textContent('#hint'))
  assert.equal(await car.isVisible('#live'), false)
  assert.equal((await admin('state')).status, 'unlocking')
  assert.equal(peers.length, 1)
  await car.waitForFunction(() => {
    const canvas = document.querySelector('#loginDisplay canvas')
    return (
      canvas?.width === 1024 &&
      canvas.getBoundingClientRect().width > 100 &&
      canvas.getContext('2d').getImageData(1023, 511, 1, 1).data[0] === 79
    )
  })
  await car.fill('#loginKeys', 'x')
  await car.tap('#loginEnter')
  await waitFor(() => assert.equal(peers[0].keyEvents, 4))
  assert.equal(await car.inputValue('#loginKeys'), '')
  assert.equal(cleartext, false)
  // macOS can immediately relock the console when the last VNC client
  // disconnects. Model that behavior without touching a real Mac.
  peers[0].once('close', () => poll('unlockable').catch(() => {}))
  await poll('online', true)
  await car.getByText('Connecting to Mac…', { exact: true }).waitFor()
  assert.equal(peers[0].destroyed, false)
  assert.equal(peers[0].listenerCount('data'), 0)
  assert.equal((await admin('state')).viaLogin, true)
  assert.equal(links, 1)
  assert.equal(channels.size, 2)
  assert.equal(await car.locator('#loginDisplay canvas').count(), 0)
  const { channel } = await admin('capture')
  // The fake native endpoint signs the request. Neither page sees the menu key.
  await mac.exposeFunction('syntheticScreenSharing', async (point) => {
    const response = await fetch(base + '/click', {
      method: 'POST',
      headers: {
        Origin: base,
        'X-Dive': 'local',
        'X-Dive-Menu': menuKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...point, channel, width: 1280, height: 640 }),
    })
    return response.ok ? 'sent' : 'unavailable'
  })
  await mac.goto(base + '/mac')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  assert.equal(await car.getAttribute('#mic', 'aria-pressed'), 'false')
  assert.equal(await mac.evaluate(() => window.captures), 1)
  assert.equal(peers[0].destroyed, false)
  assert.equal((await admin('state')).status, 'live')
  // Late RFB data is drained locally without interfering with the new stream.
  peers[0].push(Buffer.alloc(4096, 1))
  await waitFor(() => assert.equal(peers[0].readableLength, 0))
  await car.touchscreen.tap(885, 330)
  await car.waitForSelector('#clickMarker.sent', { state: 'attached' })
  assert.deepEqual(peers[0].pointers, [[5, 0, 3, 0, 1, 0, 5, 1, 3, 0, 1, 0, 5, 0, 3, 0, 1, 0]])
  assert.equal(cleartext, false)
  await car.tap('#stop')
  await car.waitForSelector('#retry')
  await waitFor(() => assert.equal(peers[0].destroyed, true))
  assert.equal((await admin('state')).viaLogin, false)
  assert.equal(peers[0].keyEvents, 4)
  assert.equal(await car.isVisible('#live'), false)
  assert.deepEqual(errors, [])
})

test('only the current opted-in menu can issue a primary click after the live handoff', async (t) => {
  const { begin, car, peers, poll, admin, mac, base, menuKey } = await ready(t)
  const click = async (point, key = menuKey) => {
    const response = await fetch(base + '/click', {
      method: 'POST',
      headers: {
        Origin: base,
        'X-Dive': 'local',
        'X-Dive-Menu': key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(point),
    })
    return response.status
  }
  await begin()
  await car.waitForSelector('#loginScreen')
  assert.equal(await click({}), 409)
  await poll('online')
  await car.getByText('Connecting to Mac…', { exact: true }).waitFor()
  const { channel } = await admin('capture')
  const point = { channel, id: 1, x: 0.25, y: 0.75, width: 512, height: 256 }
  assert.equal(await click(point), 409)
  await mac.goto(base + '/mac')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  assert.equal(await click(point), 409)
  await poll('online', true)
  assert.equal(await click(point, 'wrong-menu'), 404)
  assert.equal((await admin('click')).error, 'missing')
  for (const bad of [
    { x: -0.1 },
    { y: 1 },
    { y: '0.5' },
    { x: null },
    { id: 0 },
    { channel: 'previous' },
    { height: 300 },
    { width: 0 },
  ])
    assert.equal(await click({ ...point, ...bad }), 409)
  assert.deepEqual(peers[0].pointers, [])
  assert.equal(await click(point), 200)
  assert.deepEqual(peers[0].pointers, [
    [5, 0, 1, 0, 1, 128, 5, 1, 1, 0, 1, 128, 5, 0, 1, 0, 1, 128],
  ])
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(await click(point), 409)
  const wheel = { ...point, id: 2, kind: 'scroll', dx: 0, dy: -48 }
  assert.equal(await click({ ...wheel, dy: 481 }), 409)
  assert.equal(await click(wheel), 200)
  assert.deepEqual(
    peers[0].pointers.at(-1),
    [5, 0, 1, 0, 1, 128, 5, 16, 1, 0, 1, 128, 5, 0, 1, 0, 1, 128]
  )
  const drag = { ...point, id: 3, kind: 'drag', endX: 0.5, endY: 0.5 }
  assert.equal(await click({ ...drag, endX: 1 }), 409)
  assert.equal(await click(drag), 200)
  assert.deepEqual(
    peers[0].pointers.at(-1),
    [5, 0, 1, 0, 1, 128, 5, 1, 1, 0, 1, 128, 5, 1, 2, 0, 1, 0, 5, 0, 2, 0, 1, 0]
  )
  await poll('online', false)
  assert.equal(await click({ ...point, id: 4 }), 409)
  await poll('unlockable', true)
  assert.equal(await click({ ...point, id: 5 }), 409)
  assert.equal(peers[0].pointers.length, 3)
  assert.equal(peers[0].keyEvents, 0)
  assert.equal(peers[0].destroyed, true)
})

test('only the same browser can continue and an abandoned handoff releases Screen Sharing', async (t) => {
  const { id, begin, mac, car, peers, poll, admin, advance } = await ready(t)
  await car.evaluate(() => {
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      if (data !== 'stream') return send.call(this, data)
      // Delay confirmation while a stale packet arrives from the old channel.
      send.call(this, new Uint8Array([1]))
      window.awaitingSwitch = true
    }
  })
  await begin()
  await car.waitForSelector('#loginScreen')
  await poll('online')
  await car.waitForFunction(() => window.awaitingSwitch)
  assert.equal((await admin('capture')).error, 'offline')
  assert.equal(await requestAnotherView(mac, id, false), 4001)
  assert.equal(peers[0].keyEvents, 0)
  assert.equal(peers[0].destroyed, false)
  assert.equal(await car.isVisible('#loginScreen'), false)
  advance(11000)
  await poll()
  await waitFor(() => assert.equal(peers[0].destroyed, true))
  await car.waitForSelector('#retry')
  assert.equal((await admin('state')).viaLogin, false)
  assert.equal(await mac.evaluate(() => window.captures), 0)
})

test('the phone opens only the native lock screen and masks forwarded keystrokes', async (t) => {
  const { begin, car, peers, errors } = await ready(t)
  await car.setViewportSize({ width: 368, height: 695 })
  await begin()
  await car.screenshot({ path: 'artifacts/login-phone-synthetic.png' })
  await car.waitForSelector('#loginScreen')
  await car.waitForFunction(() => {
    const canvas = document.querySelector('#loginDisplay canvas')
    return (
      canvas?.width === 1024 && canvas.getContext('2d').getImageData(1023, 511, 1, 1).data[0] === 79
    )
  })
  assert.match(await car.textContent('#loginGuide'), /Unlock your Mac/)
  assert.doesNotMatch(await car.textContent('#loginGuide'), /again|Step/)
  assert.equal(await car.isVisible('#loginErase svg'), true)
  assert.match(await car.textContent('#loginTime'), /[0-9]+ s/)
  const input = car.locator('#loginKeys')
  const prompt = await input.getAttribute('placeholder')
  assert.equal(peers[0].keyEvents, 0)
  await car.locator('#loginDisplay canvas').first().tap()
  assert.equal(await car.evaluate(() => document.activeElement.id), 'loginKeys')
  assert.equal(peers[0].keyEvents, 0)
  await input.pressSequentially('Xy3')
  assert.equal(await input.inputValue(), '')
  assert.equal(await input.getAttribute('placeholder'), '•••')
  await car.screenshot({ path: 'artifacts/lock-phone-synthetic.png' })
  await input.press('Backspace')
  await car.tap('#loginErase')
  assert.equal(await input.getAttribute('placeholder'), '•')
  await input.press('Enter')
  await waitFor(() => assert.equal(peers[0].keyEvents, 12))
  assert.equal(await input.getAttribute('placeholder'), prompt)
  for (const [width, height] of [
    [320, 340],
    [375, 400],
    [740, 355],
    [1180, 660],
  ]) {
    await car.setViewportSize({ width, height })
    await car.waitForFunction(
      () =>
        document.body.scrollWidth <= innerWidth &&
        document.querySelector('#loginEnter').getBoundingClientRect().bottom <= innerHeight
    )
    assert.ok((await car.locator('#loginDisplay').boundingBox()).height >= 68)
  }
  await car.screenshot({ path: 'artifacts/lock-wide-synthetic.png' })
  await input.fill('z')
  await car.tap('#stop')
  await car.waitForSelector('#retry')
  assert.equal(await input.inputValue(), '')
  assert.equal(await input.getAttribute('placeholder'), prompt)
  assert.equal(await car.evaluate(() => document.body.style.height), '')
  assert.deepEqual(errors, [])
})

test('a network failure loading the login viewer waits without repeating a Mac login', async (t) => {
  const { car, peers, admin } = await ready(t)
  await car.route('**/novnc/core/rfb.js', (route) => route.abort('internetdisconnected'))
  await car.getByRole('button', { name: 'Unlock', exact: true }).tap()
  await car.waitForSelector('#resumeLogin')
  assert.equal(await car.textContent('#heading'), 'Reconnecting…')
  assert.equal(await car.isVisible('#macLogin'), false)
  assert.equal((await admin('state')).status, 'offline')
  assert.equal(peers.length, 1)
  assert.equal((await admin('state')).prepared, true)
  assert.ok(!peers[0].drew)
  await car.tap('#stop')
  await car.waitForSelector('#retry')
})

test('network recovery releases the used socket and never replays sign-in if macOS locks', async (t) => {
  const { begin, car, peers, poll, admin, mac, base, interrupt, errors } = await ready(t)
  await begin()
  await car.waitForSelector('#loginScreen')
  await poll('online')
  await car.getByText('Connecting to Mac…', { exact: true }).waitFor()
  await mac.goto(base + '/mac')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  assert.equal((await admin('state')).viaLogin, true)
  peers[0].once('close', () => poll('unlockable').catch(() => {}))
  interrupt('/link')
  await car.getByText('Unlock your Mac to resume sharing.').waitFor()
  assert.equal(await car.textContent('#heading'), 'Reconnecting…')
  assert.equal((await admin('state')).viaLogin, false)
  assert.equal(peers[0].destroyed, true)
  assert.equal(peers.length, 1)
  assert.equal(await car.isVisible('#resumeLogin'), false)
  assert.equal(await car.locator('#macPassword').count(), 0)
  await poll('online')
  await car.evaluate(() => window.dispatchEvent(new Event('online')))
  await car.getByText('Waiting for the Mac app.', { exact: true }).waitFor()
  await mac.goto(base + '/mac')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  assert.equal((await admin('state')).viaLogin, false)
  await car.tap('#stop')
  await car.waitForSelector('#retry')
  assert.deepEqual(errors, [])
})

test('local disconnect, a new lock or a lost browser each release the passive connection', async (t) => {
  const { begin, prepare, car, peers, poll, admin, mac, base, errors } = await ready(t)
  const stream = async () => {
    await begin()
    await car.waitForSelector('#loginScreen')
    await poll('online')
    await car.getByText('Connecting to Mac…', { exact: true }).waitFor()
    await mac.goto(base + '/mac')
    await car.waitForFunction(() => document.querySelector('#image').width === 1280)
    assert.equal((await admin('state')).viaLogin, true)
  }
  const retry = async () => {
    await car.waitForSelector('#retry')
    assert.equal(await car.isVisible('#live'), false)
    assert.equal((await admin('state')).viaLogin, false)
    await prepare()
    await car.click('#retry')
    await car.locator('.computer .unlockable').waitFor()
  }
  await stream()
  peers[0].destroy()
  await retry()
  await stream()
  await poll('unlockable')
  await retry()
  assert.equal(peers[1].destroyed, true)
  await stream()
  await car.close()
  await waitFor(() => assert.equal(peers[2].destroyed, true))
  assert.equal((await admin('state')).status, 'offline')
  assert.deepEqual(errors, [])
})

test('Apple refusal stays local and leaves a locked Mac unavailable', async (t) => {
  const { car, admin, peers, mac } = await ready(t, { accept: false })
  await car.waitForSelector('.computer .locked')
  assert.equal(await car.locator('.computer .primary').isDisabled(), true)
  assert.equal(await car.locator('#macLogin,#macPassword').count(), 0)
  assert.equal((await admin('state')).prepared, false)
  assert.equal(peers[0].destroyed, true)
  assert.equal(await mac.evaluate(() => window.captures), 0)
})

test('only a fresh, opted-in local menu can prepare or release a socket', async (t) => {
  const { base, menuKey, admin, peers, fields, poll, prepare, car, stopPoll, advance } =
    await ready(t, { autoPrepare: false })
  const denied = async (key, origin) => {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/prepare', {
      headers: { 'X-Dive-Menu': key },
      origin,
    })
    await assert.rejects(once(ws, 'open'))
  }
  await denied('wrong')
  await denied(menuKey, base)
  await poll('locked')
  assert.equal(await localHelper(menuKey, fields), 1)
  assert.equal(peers.length, 0)
  await prepare()
  assert.equal((await admin('unprepare')).error, 'missing')
  assert.equal(await localHelper(menuKey, fields), 1)
  assert.equal(peers.length, 1)
  await poll('locked')
  assert.equal(peers[0].destroyed, true)
  await prepare()
  const cancel = await fetch(base + '/unprepare', {
    method: 'POST',
    headers: { Origin: base, 'X-Dive': 'local', 'X-Dive-Menu': menuKey },
  })
  assert.ok(cancel.ok)
  assert.equal(peers[1].destroyed, true)
  await car.reload()
  await car.waitForSelector('.computer .locked')
  await poll('online')
  stopPoll()
  advance(4000)
  assert.equal(await localHelper(menuKey, fields), 1)
  assert.equal(peers.length, 2)
})

test('unlock expires and a lost menu releases login while the viewer waits for the Mac', async (t) => {
  const { id, begin, prepare, mac, car, peers, admin, advance, login, browser, stopPoll } =
    await ready(t)
  const other = await browser.newPage()
  await login(other, 'separate@example.test')
  assert.equal(await requestAnotherView(other, id, true), 4002)
  assert.equal(await requestAnotherView(car, id, false), 4002)
  assert.ok(!peers[0].drew)
  await begin()
  assert.equal(await requestAnotherView(mac, id, true), 4001)
  advance(121000)
  await car.waitForSelector('#retry')
  assert.equal(peers[0].destroyed, true)
  await prepare()
  await car.click('#retry')
  await begin()
  stopPoll()
  advance(4000)
  await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
  await car.getByText('Waiting for your Mac to come online.').waitFor()
  assert.equal(peers[1].destroyed, true)
  assert.equal((await admin('state')).status, 'offline')
  assert.equal(await car.locator('#macUser,#macPassword').count(), 0)
  assert.equal(peers.length, 2)
  assert.equal(await mac.evaluate(() => window.captures), 0)
  await car.tap('#stop')
  await car.waitForSelector('#retry')
})

test('turning off the option or revoking the viewer closes the login and clears its fields', async (t) => {
  const { begin, prepare, mac, car, peers, poll, admin } = await ready(t)
  await begin()
  await poll('locked')
  await car.waitForSelector('#retry')
  assert.equal(peers[0].destroyed, true)
  await car.click('#retry')
  await car.waitForSelector('.computer .locked')
  assert.equal(await car.locator('.computer .primary').isDisabled(), true)
  await prepare()
  await car.reload()
  await begin()
  await car.fill('#loginKeys', 'x')
  mac.once('dialog', (dialog) => dialog.accept())
  await mac.click('#logoutAll')
  await car.waitForSelector('#retry')
  assert.equal(await car.inputValue('#loginKeys'), '')
  assert.equal(await car.getAttribute('#loginKeys', 'placeholder'), 'Mac password')
  await waitFor(() => assert.equal(peers[1].destroyed, true))
  assert.equal((await admin('state')).linked, true)
})

test('unused preparation expires on a missing heartbeat, lost Apple socket or unlink', async (t) => {
  const { prepare, peers, poll, stopPoll, admin, advance, car, base } = await ready(t)
  assert.equal((await admin('state')).prepared, true)
  const deviceData = await car.evaluate(
    async () => (await (await import('/login.js')).api('/api/me')).devices[0]
  )
  assert.deepEqual(Object.keys(deviceData).sort(), ['id', 'name', 'status'])
  assert.equal((await fetch(base + '/mac-auth.js')).status, 404)
  peers[0].destroy()
  await waitFor(() => assert.equal(peers[0].destroyed, true))
  assert.equal((await poll()).availability, 'locked')
  await prepare()
  stopPoll()
  advance(4000)
  await waitFor(() => assert.equal(peers[1].destroyed, true))
  await prepare()
  await admin('unlink')
  assert.equal(peers[2].destroyed, true)
  assert.equal((await admin('state')).prepared, false)
  assert.ok(peers.every((peer) => !peer.drew && peer.keyEvents === 0))
})

test('attempt limits apply even if a browser never consumes the prepared connection', async (t) => {
  const { car, id, peers, admin } = await ready(t)
  for (let i = 0; i < 3; i++) {
    const offered = await car.evaluate(
      (id) =>
        new Promise((resolve) => {
          const socket = new WebSocket('ws://' + location.host + '/link')
          let requested = false
          socket.onopen = () => socket.send(JSON.stringify({ id, unlock: true }))
          socket.onmessage = ({ data }) => {
            if (requested) return
            requested = JSON.parse(data).type === 'requested'
            socket.close()
          }
          socket.onclose = () => resolve(requested)
        }),
      id
    )
    assert.equal(offered, true)
    assert.equal((await admin('state')).prepared, true)
  }
  await car.getByRole('button', { name: 'Unlock', exact: true }).tap()
  await car.waitForSelector('#retry')
  assert.match(await car.textContent('#hint'), /five minutes/)
  assert.equal(peers.length, 1)
  assert.ok(!peers[0].drew)
})
