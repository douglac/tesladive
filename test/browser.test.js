// SPDX-License-Identifier: GPL-3.0-only
import { installBridge } from './fixture.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { setup, link, join, owner } from './support.js'

const port = 14765
const url = 'http://127.0.0.1:' + port
async function pair(t, mode) {
  const { login, presence, admin, interrupt } = await setup(t, port, {
    directOnly: true,
    allowRelay: [
      'relay',
      'olderMac',
      'stalledRTC',
      'noMacRTC',
      'direct',
      'recoverRTC',
      'retryTwice',
      'delayedRTC',
    ].includes(mode),
  })
  presence()
  const chrome = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  const mac = await chrome.newPage({ viewport: { width: 1024, height: 680 } })
  const car = await chrome.newPage({ hasTouch: true, viewport: { width: 1180, height: 720 } })
  const errors = []
  t.after(async () => {
    if (!t.passed)
      console.log(
        errors,
        await mac.textContent('#state'),
        await car.textContent('#state'),
        await car.textContent('#stats')
      )
    await chrome.close()
  })
  const frames = []
  for (const page of [mac, car]) {
    page.setDefaultTimeout(mode === 'stalledRTC' ? 69000 : 9000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && !/404|401/.test(m.text())) errors.push(m.text())
    })
    page.on('websocket', (ws) =>
      ws.on('framesent', ({ payload }) => {
        if (Buffer.isBuffer(payload)) frames.push(payload)
      })
    )
    await page.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        value: async () => {
          throw Error('Real screen capture is forbidden in tests')
        },
      })
    })
  }
  await mac.addInitScript(installBridge, mode)
  if (mode === 'lostStop')
    await car.addInitScript(() => {
      // Lose the first clean close frame, as if the network went down at
      // precisely the moment the user selected End Session on their Mac.
      const original = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onclose')
      Object.defineProperty(WebSocket.prototype, 'onclose', {
        set(handler) {
          if (!handler) return original.set.call(this, handler)
          original.set.call(this, (e) => {
            if (e.code === 1000 && !window.stopLost) {
              window.stopLost = true
              return handler(new CloseEvent('close', { code: 1006 }))
            }
            handler(e)
          })
        },
      })
    })
  if (mode === 'olderMac')
    await mac.addInitScript(() => {
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.startsWith('{')) {
          const hello = JSON.parse(data)
          delete hello.auto
          data = JSON.stringify(hello)
        }
        return send.call(this, data)
      }
    })
  if (['unsupported', 'relay', 'olderMac'].includes(mode))
    await car.addInitScript(() => {
      window.RTCPeerConnection = undefined
    })
  if (mode === 'noMacRTC')
    await mac.addInitScript(() => {
      window.RTCPeerConnection = undefined
    })
  if (['recoverRTC', 'retryTwice'].includes(mode))
    await car.addInitScript((mode) => {
      let remaining = mode === 'recoverRTC' ? 1 : 2
      const original = RTCPeerConnection.prototype.setRemoteDescription
      RTCPeerConnection.prototype.setRemoteDescription = function (...args) {
        if (--remaining === 0) RTCPeerConnection.prototype.setRemoteDescription = original
        return Promise.reject(Error('simulated first failure'))
      }
    }, mode)
  if (mode === 'static')
    await mac.addInitScript(() => {
      const send = RTCDataChannel.prototype.send
      window.repeats = 0
      RTCDataChannel.prototype.send = function (packet) {
        if (packet.byteLength === 34) window.repeats++
        send.call(this, packet)
      }
    })
  if (mode === 'mobileRTC')
    for (const page of [mac, car])
      await page.addInitScript(() => {
        const send = RTCDataChannel.prototype.send
        RTCDataChannel.prototype.send = function (packet) {
          setTimeout(() => {
            if (this.readyState === 'open') send.call(this, packet)
          }, 140)
        }
      })
  if (mode === 'delayedRTC')
    await car.addInitScript(() => {
      const original = RTCPeerConnection.prototype.setRemoteDescription
      RTCPeerConnection.prototype.setRemoteDescription = async function (...args) {
        await new Promise((done) => setTimeout(done, 12000))
        return original.apply(this, args)
      }
    })
  if (mode === 'stalledRTC')
    await car.addInitScript(() => {
      RTCPeerConnection.prototype.setRemoteDescription = () => new Promise(() => {})
    })
  if (mode === 'drop')
    await mac.addInitScript(() => {
      const send = RTCDataChannel.prototype.send
      RTCDataChannel.prototype.send = function (data) {
        window.channel = this
        send.call(this, data)
      }
    })
  await login(mac)
  await link(mac)
  await login(car)
  await admin('state', 'online')
  if (mode === 'direct') {
    mkdirSync('artifacts', { recursive: true })
    await car.screenshot({ path: 'artifacts/computers.png' })
  }
  assert.equal(await mac.evaluate(() => window.captures), 0)
  assert.equal(await car.isVisible('#live'), false)
  await join(car)
  await car.waitForFunction(
    () => document.querySelector('#heading').textContent === 'Connecting to Mac…'
  )
  if (mode === 'earlyLoss') {
    interrupt('/link')
    await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
    await car.getByText('Waiting for the Mac app.', { exact: true }).waitFor()
  }
  await mac.goto(url + '/mac')
  const verify = async () => {
    assert.deepEqual(errors, [])
    assert.equal(await mac.evaluate(() => window.captures), 1)
    assert.ok(
      !frames.some(
        (f) =>
          f.includes('Hello from the Tesla') ||
          f.includes('"type":"click"') ||
          f.includes(Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]))
      )
    )
  }
  return { car, mac, frames, verify, interrupt, admin }
}
test('missing WebRTC refuses capture without a relay', async (t) => {
  const { mac, car } = await pair(t, 'unsupported')
  await car.waitForSelector('#retry')
  assert.match(await car.textContent('#heading'), /Direct connection/)
  assert.equal(await mac.evaluate(() => window.captures), 0)
})

test('direct failure starts encrypted relay without a second tap', async (t) => {
  const { mac, car, verify, frames } = await pair(t, 'relay')
  assert.equal(await car.locator('#relay').count(), 0)
  await car.waitForFunction(() =>
    document.querySelector('#stats').textContent.includes('Relay · E2EE')
  )
  const before = frames.length
  await car.tap('#toggle')
  await car.fill('#message', 'Hello from the Tesla')
  await car.tap('#talk button')
  await mac.getByText('Hello from the Tesla', { exact: true }).waitFor()
  assert.ok(frames.length > before)
  await verify()
  await car.click('#stop')
  await car.waitForSelector('#retry')
  assert.equal(await car.isVisible('#relay'), false)
})
for (const mode of ['noMacRTC', 'stalledRTC'])
  test('automatic Relay with ' + mode, async (t) => {
    const { car, verify } = await pair(t, mode)
    await car.waitForFunction(() =>
      document.querySelector('#stats').textContent.includes('Relay · E2EE')
    )
    await verify()
  })
test('Relay appears at 30 seconds without moving the panel or timer', async (t) => {
  const { car, verify } = await pair(t, 'stalledRTC')
  await car.getByText('Checking WebRTC connectivity.').waitFor()
  const metrics = () =>
    car.evaluate(() =>
      ['panel', 'heading', 'remaining'].map((id) => {
        const { x, y, width, height } = document.getElementById(id).getBoundingClientRect()
        return [x, y, width, height]
      })
    )
  const button = car.getByRole('button', { name: 'Connect via Relay' })
  assert.equal(await button.count(), 0)
  const before = await metrics()
  await button.waitFor({ timeout: 33500 })
  assert.match(await car.textContent('#remaining'), /· (30|29) s/)
  assert.deepEqual(await metrics(), before)
  await button.click()
  await car.waitForFunction(
    () => document.querySelector('#stats').textContent.includes('Relay · E2EE'),
    null,
    { timeout: 5000 }
  )
  assert.equal(await button.count(), 0)
  await verify()
})
test('Cancel during direct setup prevents automatic relay', async (t) => {
  const { mac, car, admin } = await pair(t, 'stalledRTC')
  await car.getByText('Checking WebRTC connectivity.').waitFor()
  await car.tap('#stop')
  await car.waitForSelector('#retry')
  await mac.waitForSelector('#retry')
  await car.waitForTimeout(4250)
  assert.equal(await mac.evaluate(() => window.captures), 0)
  assert.equal((await admin('state')).status, 'offline')
})
test('an older Mac without automatic negotiation gets a fresh relay channel', async (t) => {
  const { mac, car, verify } = await pair(t, 'olderMac')
  await mac.waitForSelector('#retry')
  await car.getByText('Waiting for the Mac app.', { exact: true }).waitFor()
  await mac.goto(url + '/mac')
  await car.waitForFunction(() =>
    document.querySelector('#stats').textContent.includes('Relay · E2EE')
  )
  await verify()
})
test('a lost data channel stops the stream without a relay', async (t) => {
  const { mac, car, frames } = await pair(t, 'drop')
  await car.waitForFunction(() => document.querySelector('#stats').textContent.includes('WebRTC'))
  const before = frames.length
  await mac.evaluate(() => window.channel.close())
  await car.waitForFunction(() => document.querySelector('#live').hidden)
  assert.equal(frames.length, before)
})

test('synthetic streaming and chat stay off the hub', async (t) => {
  const { mac, car, frames, verify } = await pair(t, 'direct')
  await car.waitForFunction(() => document.querySelector('#stats').textContent.includes('WebRTC'))
  const before = frames.length
  const tapStart = Date.now()
  await car.touchscreen.tap(295, 360)
  await mac.waitForFunction(() => window.clicks.length === 1)
  assert.deepEqual(await mac.evaluate(() => window.clicks[0]), { id: 1, x: 0.25, y: 0.5 })
  await car.waitForSelector('#clickMarker.sent', { state: 'attached' })
  t.diagnostic('Synthetic tap acknowledged in ' + (Date.now() - tapStart) + ' ms.')
  await car.tap('#toggle')
  await car.fill('#message', 'Hello from the Tesla <b>test</b>')
  await car.tap('#talk button')
  await mac.waitForSelector('#messages p')
  assert.equal(await mac.textContent('#messages p'), 'Hello from the Tesla <b>test</b>')
  assert.equal(await mac.locator('#messages b').count(), 0)
  await mac.fill('#message', 'received')
  await mac.click('#talk button')
  await car.getByText('received').waitFor()
  await car.tap('#hide')
  await car.tap('#zoom')
  assert.equal(await car.textContent('#zoom span'), 'Fit to screen')
  await car.tap('#zoom')
  const samples = await car.evaluate(async () => {
    const canvas = document.querySelector('canvas')
    const results = []
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1100))
      results.push({
        metric: document.querySelector('#stats').innerText,
        size: canvas.toDataURL().length,
      })
    }
    return results
  })
  assert.ok(new Set(samples.map((s) => s.size)).size > 1)
  assert.ok(samples.every((s) => s.metric.includes('WebRTC')))
  t.diagnostic(samples.map((s) => s.metric).join(' / '))
  await car.screenshot({ path: 'artifacts/stream-otp.png' })
  assert.equal(frames.length, before)
  if (await car.locator('#dock.folded').count()) await car.tap('#fold')
  await car.click('#stop')
  for (const page of [mac, car]) {
    await page.waitForSelector('#retry')
    assert.equal(await page.textContent('#messages'), '')
    assert.equal(await page.evaluate(() => document.querySelector('canvas').width), 1)
  }
  await verify()
})
test('only deliberate taps inside the visible image click, including after zoom and pan', async (t) => {
  const { mac, car, verify } = await pair(t, 'stream')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  const pointer = car.locator('#pointer')
  const clicks = () => mac.evaluate(() => window.clicks)
  const dock = car.locator('#dock')
  const expand = async () => {
    if (await dock.evaluate((d) => d.classList.contains('folded'))) await car.tap('#fold')
  }
  assert.equal(await pointer.getAttribute('aria-pressed'), 'true')
  assert.equal(
    await pointer.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(255, 116, 75)'
  )
  await car.touchscreen.tap(590, 7) // top black bar
  await expand()
  await car.tap('#toggle')
  await car.touchscreen.tap(300, 200) // dismiss chat
  assert.equal(await car.isVisible('#chat'), false)
  await pointer.tap()
  await car.touchscreen.tap(590, 360) // view only
  await expand()
  await pointer.tap()
  await car.evaluate(() => document.querySelector('#image').click())
  await car.mouse.move(400, 280)
  await car.mouse.down()
  await car.mouse.move(500, 350, { steps: 5 })
  await car.mouse.up()
  await car.mouse.click(380, 340, { delay: 720 })
  await car.mouse.click(420, 210, { button: 'right' })
  await car.keyboard.down('Shift')
  await car.mouse.click(460, 300)
  await car.keyboard.up('Shift')
  await car.tap('#zoom')
  await car.evaluate(() => document.querySelector('#viewport').scrollTo(295, 180))
  await car.waitForTimeout(120)
  assert.deepEqual(await clicks(), [])
  const previous = await mac.evaluate(() => window.gestures.length)
  await car.touchscreen.tap(295, 540)
  await mac.waitForFunction(() => window.clicks.length === 1)
  assert.deepEqual(await clicks(), [{ id: previous + 1, x: 0.25, y: 0.5 }])
  await car.waitForSelector('#clickMarker.sent', { state: 'attached' })
  await car.tap('#zoom')
  await car.setViewportSize({ width: 1280, height: 540 })
  await car.touchscreen.tap(10, 270)
  await car.mouse.click(880, 270)
  await mac.waitForFunction(() => window.clicks.length === 2)
  assert.deepEqual((await clicks())[1], { id: previous + 2, x: 0.75, y: 0.5 })
  await expand()
  await car.tap('#stop')
  await car.waitForSelector('#retry')
  assert.equal(await car.isVisible('#clickMarker'), false)
  assert.equal((await clicks()).length, 2)
  await verify()
})

test('a field tap focuses the keyboard, forwards each edit once and forgets the text', async (t) => {
  const { mac, car, frames, verify } = await pair(t, 'typing')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  await car.evaluate(() => {
    window.shows = 0
    Object.defineProperty(navigator, 'virtualKeyboard', {
      value: { show: () => window.shows++ },
    })
  })
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#macText:focus')
  assert.equal(await car.evaluate(() => window.shows), 1)
  assert.equal(await car.isVisible('#stop'), true)
  await car.keyboard.insertText('Sample café 🚗')
  await car.keyboard.press('Backspace')
  await car.keyboard.press('Enter')
  await car.locator('#macText').evaluate((input) => {
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.value = '語'
    input.dispatchEvent(new InputEvent('input', { isComposing: true }))
    input.dispatchEvent(new CompositionEvent('compositionend'))
    input.dispatchEvent(new InputEvent('input'))
  })
  await car.tap('#textErase')
  await car.tap('#textEnter')
  await mac.waitForFunction(() => window.edits.length >= 6)
  assert.equal(await car.inputValue('#macText'), '')
  assert.deepEqual(await mac.evaluate(() => window.edits), [
    { id: 1, op: 'insert', text: 'Sample café 🚗' },
    { id: 1, op: 'backspace' },
    { id: 1, op: 'enter' },
    { id: 1, op: 'insert', text: '語' },
    { id: 1, op: 'backspace' },
    { id: 1, op: 'enter' },
  ])
  assert.ok(!frames.some((data) => data.includes('Sample café') || data.includes('"type":"edit"')))
  await car.setViewportSize({ width: 390, height: 440 })
  await car.waitForFunction(
    () => document.querySelector('#typeBar').getBoundingClientRect().bottom <= 440
  )
  assert.equal(await car.evaluate(() => document.documentElement.scrollWidth), 390)
  await car.tap('#textClose')
  assert.equal(await car.isVisible('#typeBar'), false)
  await car.tap('#stop')
  await mac.waitForSelector('#retry')
  await verify()
})

test('touch keys appear automatically when the browser declines to open a keyboard', async (t) => {
  const { mac, car, verify } = await pair(t, 'typing')
  await picture(car)
  await car.evaluate(() => {
    Object.defineProperty(navigator, 'virtualKeyboard', {
      value: {
        show() {
          throw Error('No native keyboard')
        },
      },
    })
  })
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#touchKeys')
  const key = (name) => car.locator('#touchKeys').getByRole('button', { name, exact: true })
  for (const label of ['Shift', 'H', 'i', 'Space', '123', '7', 'ABC', '.']) await key(label).tap()
  await mac.waitForFunction(() => window.edits.length === 5)
  assert.equal(await mac.evaluate(() => window.edits.map((edit) => edit.text).join('')), 'Hi 7.')
  assert.equal(await car.inputValue('#macText'), '')
  mkdirSync('artifacts', { recursive: true })
  await car.screenshot({ path: 'artifacts/keyboard-wide.png' })
  for (const [width, height] of [
    [375, 680],
    [320, 340],
    [730, 375],
  ]) {
    await car.setViewportSize({ width, height })
    await car.waitForFunction(
      () => document.querySelector('#live').getBoundingClientRect().height === innerHeight
    )
    assert.equal(await car.isVisible('#touchKeys'), true)
    assert.equal(await car.evaluate(() => document.documentElement.scrollWidth), width)
    const panel = await car.locator('#touchKeys').boundingBox()
    const bar = await car.locator('#typeBar').boundingBox()
    const stop = await car.locator('#stop').boundingBox()
    assert.ok(panel.y + panel.height <= height + 1 && stop.y + stop.height < bar.y)
    if (width === 375) await car.screenshot({ path: 'artifacts/keyboard-phone.png' })
  }
  await car.tap('#textClose')
  assert.equal(await car.isVisible('#touchKeys'), false)
  await car.tap('#stop')
  await mac.waitForSelector('#retry')
  await verify()
})

test('a native keyboard suppresses touch keys and releases the viewport on close', async (t) => {
  const { car, mac, verify } = await pair(t, 'typing')
  await picture(car)
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#macText:focus')
  await car.setViewportSize({ width: 1180, height: 390 })
  await car.waitForTimeout(850)
  assert.equal(await car.isVisible('#touchKeys'), false)
  assert.equal(await car.isVisible('#macText'), true)
  await car.tap('#textClose')
  assert.equal(await car.evaluate(() => document.querySelector('#live').style.height), '')
  await car.tap('#stop')
  await mac.waitForSelector('#retry')
  await verify()
})

test('only the most recent editable tap can open the keyboard and focus loss closes it', async (t) => {
  const { mac, car, verify } = await pair(t, 'typing')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  await mac.evaluate(() => (window.detectionDelay = 350))
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#clickMarker.sent', { state: 'attached' })
  await car.tap('#toggle')
  await car.waitForTimeout(450)
  assert.equal(await car.isVisible('#typeBar'), false)
  await car.tap('#hide')
  await car.touchscreen.tap(590, 360)
  await mac.waitForFunction(() => window.clicks.length === 2)
  await car.waitForTimeout(450)
  assert.equal(await car.isVisible('#typeBar'), false)
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#macText:focus')
  await mac.evaluate(() => (window.editable = false))
  await car.waitForSelector('#typeBar', { state: 'hidden' })
  assert.equal(await car.isVisible('#live'), true)
  assert.deepEqual(await mac.evaluate(() => window.edits), [])
  await car.tap('#stop')
  await mac.waitForSelector('#retry')
  await verify()
})

const picture = (car) => car.waitForFunction(() => document.querySelector('#image').width === 1280)
async function recover(mac, car) {
  await car.getByText('Waiting for the Mac app.', { exact: true }).waitFor()
  assert.equal(await car.textContent('#heading'), 'Reconnecting…')
  await mac.goto(url + '/mac')
  await picture(car)
  assert.equal(await car.textContent('#state'), 'Live')
  assert.equal(await car.isVisible('#retry'), false)
  assert.equal(await car.isVisible('#stop'), true)
}

test('reconnects the same page after repeated outages without replaying input or chat', async (t) => {
  const { mac, car, interrupt, verify, admin } = await pair(t, 'typing')
  await picture(car)
  await car.tap('#toggle')
  await car.fill('#message', 'Do not repeat')
  await car.tap('#talk button')
  await mac.waitForSelector('#messages p')
  await car.tap('#hide')
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#macText:focus')
  await car.keyboard.insertText('One edit')
  await mac.waitForFunction(() => window.edits.length === 1)
  await car.evaluate(() => {
    const request = window.fetch
    window.attempts = 0
    window.blockNetwork = true
    window.fetch = async (...args) => {
      if (args[0] === '/api/me') {
        window.attempts++
        if (window.blockNetwork) throw new TypeError('Offline')
      }
      return request(...args)
    }
  })
  interrupt('/link')
  await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
  await car.waitForFunction(() => window.attempts >= 2)
  assert.equal(await car.isVisible('#typeBar'), false)
  assert.equal(await car.inputValue('#macText'), '')
  assert.equal(await car.isVisible('#retry'), false)
  assert.equal(await car.textContent('#remaining'), '')
  assert.equal(await car.textContent('#messages'), '')
  assert.equal(await car.isVisible('header #stop'), true)
  assert.equal(await car.evaluate(() => document.querySelector('#image').width), 1)
  assert.equal((await admin('state')).status, 'offline')
  await car.evaluate(() => {
    window.blockNetwork = false
    window.dispatchEvent(new Event('online'))
  })
  await recover(mac, car)
  assert.equal(await car.evaluate(() => window.attempts), 3)
  assert.equal(await car.isVisible('#typeBar'), false)
  assert.equal(await car.getAttribute('#pointer', 'aria-pressed'), 'true')
  assert.deepEqual(await mac.evaluate(() => [window.clicks, window.edits]), [[], []])
  assert.equal(await mac.textContent('#messages'), '')
  await car.touchscreen.tap(590, 128)
  await car.waitForSelector('#macText:focus')
  await car.keyboard.insertText('New edit')
  await mac.waitForFunction(() => window.edits.length === 1)
  assert.equal(await mac.evaluate(() => window.edits[0].text), 'New edit')
  await car.tap('#textClose')
  await car.tap('#pointer')
  for (const path of ['/agent', '/host']) {
    interrupt(path)
    await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
    await recover(mac, car)
    assert.equal(await car.getAttribute('#pointer', 'aria-pressed'), 'false')
  }
  await admin('stop')
  await car.waitForSelector('#retry')
  await car.evaluate(() => window.dispatchEvent(new Event('online')))
  await car.waitForTimeout(650)
  assert.equal((await admin('state')).status, 'offline')
  assert.equal(await car.textContent('#heading'), 'Session ended')
  await verify()
})

test('pairing and the Mac watchdog recover, but a signed-out viewer cannot resume', async (t) => {
  const { car, mac, admin, interrupt, verify } = await pair(t, 'earlyLoss')
  await picture(car)
  await mac.evaluate(() => window.diveStopped(true))
  await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
  await recover(mac, car)
  await car.context().clearCookies()
  interrupt('/link')
  await car.waitForSelector('#retry')
  assert.equal(await car.textContent('#heading'), 'Signed out')
  assert.equal((await admin('state')).status, 'offline')
  await verify()
})

test('a stalled stream recovers automatically and Cancel stops even a pending retry', async (t) => {
  const { mac, car, admin, verify } = await pair(t, 'stream')
  await picture(car)
  // Stop outgoing requests first. Once both pull slots are pending, move
  // the elapsed-time clock past the frame deadline without sleeping 12 s.
  await car.evaluate(() => {
    RTCDataChannel.prototype.send = () => {}
  })
  await car.waitForTimeout(500)
  await car.evaluate(() => {
    const now = performance.now.bind(performance)
    performance.now = () => now() + 30000
  })
  await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
  await car.getByText('Waiting for the Mac app.', { exact: true }).waitFor()
  await car.tap('header #stop')
  await car.waitForSelector('#retry')
  await car.evaluate(() => window.dispatchEvent(new Event('online')))
  await car.waitForTimeout(1500)
  assert.equal((await admin('state')).status, 'offline')
  assert.equal(await car.textContent('#heading'), 'Session ended')
  await verify()
})

test('a lost stop notification cannot restart sharing after End Session on the Mac', async (t) => {
  const { car, admin, verify } = await pair(t, 'lostStop')
  await picture(car)
  await admin('stop')
  await car.waitForSelector('#retry')
  assert.equal(await car.evaluate(() => window.stopLost), true)
  assert.match(await car.textContent('#hint'), /stopped on your Mac/)
  assert.equal((await admin('state')).status, 'offline')
  await verify()
})

test('a failed dashboard refresh does not sign the user out or need a page reload', async (t) => {
  const { login, admin } = await setup(t, port)
  const chrome = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => chrome.close())
  const car = await chrome.newPage()
  car.setDefaultTimeout(5000)
  await login(car)
  await link(car)
  await admin('state', 'online')
  const route = (req) => req.fulfill({ status: 503, json: { error: 'unreachable' } })
  await car.route('**/api/me', route)
  await car.evaluate(() => window.dispatchEvent(new Event('online')))
  await car.getByText('Reconnecting', { exact: true }).waitFor()
  assert.equal(await car.isVisible('#dashboard'), true)
  assert.equal(await car.isVisible('#login'), false)
  await car.unroute('**/api/me', route)
  await car.evaluate(() => window.dispatchEvent(new Event('online')))
  await car.getByText('Signed in', { exact: true }).waitFor()
  assert.equal(await car.isVisible('#notice'), false)
  assert.equal(await car.isVisible('.computer .online'), true)
})

test('revoking the device during a network outage prevents automatic reconnection', async (t) => {
  const { mac, car, interrupt, admin, verify } = await pair(t, 'stream')
  await picture(car)
  interrupt('/link')
  await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
  await admin('unlink')
  await car.waitForSelector('#retry')
  assert.equal(await car.textContent('#heading'), 'Mac unlinked')
  assert.equal((await admin('state')).status, 'offline')
  await verify()
})

test('permission changes require an intentional resume and never interrupt viewing', async (t) => {
  const { mac, car, verify } = await pair(t, 'permission')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  const pointer = car.locator('#pointer')
  assert.equal(await pointer.getAttribute('aria-pressed'), 'false')
  await pointer.tap()
  assert.match(await car.textContent('#clickStatus'), /Accessibility/)
  await mac.evaluate(() => {
    window.clickStatus = 'ready'
  })
  await car.getByText(/Clicks available/).waitFor()
  assert.equal(await pointer.getAttribute('aria-pressed'), 'false')
  await pointer.tap()
  await mac.evaluate(() => {
    window.clickStatus = 'off'
  })
  await car.touchscreen.tap(590, 360)
  await car.getByText(/turn on Dive/).waitFor()
  assert.equal(await pointer.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await mac.evaluate(() => window.clicks), [])
  assert.equal(await car.isVisible('#live'), true)
  await car.tap('#stop')
  await mac.waitForSelector('#retry')
  await verify()
})
for (const [mode, hint] of [
  ['denied', /Allow Screen Recording/],
  ['locked', /unlocked/],
]) {
  test(
    'the viewer receives guidance and no frames when the screen is unavailable / ' + mode,
    async (t) => {
      const { mac, car, verify } = await pair(t, mode)
      await car.waitForSelector('#retry')
      await mac.waitForSelector('#retry')
      assert.equal(await car.textContent('#heading'), 'Screen unavailable')
      assert.match(await car.textContent('#hint'), hint)
      assert.equal(await car.isVisible('#live'), false)
      await verify()
    }
  )
}
test('unlocking makes the Mac available and locking again ends the stream', async (t) => {
  const { admin, login } = await setup(t, port, { deviceName: 'Test Mac' })
  const chrome = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  t.after(() => chrome.close())
  const mac = await chrome.newPage()
  const car = await chrome.newPage({ hasTouch: true })
  car.setDefaultTimeout(10000)
  await mac.addInitScript(installBridge, 'stream')
  await login(mac)
  await link(mac)

  // Simulate menu state changes without touching the real Mac.
  await admin('state', 'locked')
  await login(car)
  const button = car.locator('.computer .primary')
  await car.locator('.computer .locked').waitFor()
  assert.equal(await button.isDisabled(), true)
  await admin('state', 'online')
  await car.locator('.computer .online').waitFor()
  assert.equal(await button.isEnabled(), true)
  assert.equal(await mac.evaluate(() => window.captures), 0)
  assert.equal((await admin('state', 'online')).status, 'offline')

  await join(car)
  await car.waitForFunction(
    () => document.querySelector('#heading').textContent === 'Connecting to Mac…'
  )
  await mac.goto(url + '/mac')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  assert.equal((await admin('state', 'locked')).status, 'offline')
  await car.waitForSelector('#retry')
  assert.equal(await car.isVisible('#live'), false)
  assert.equal(await car.evaluate(() => document.querySelector('canvas').width), 1)
  await car.click('#retry')
  await car.locator('.computer .locked').waitFor()
  assert.equal(await button.isDisabled(), true)
  assert.equal((await admin('state')).linked, true)
})

test('the stream fills the viewport with collapsible controls and a chat overlay', async (t) => {
  const { mac, car, verify } = await pair(t, 'stream')
  await car.waitForFunction(() => document.querySelector('#image').width === 1280)
  for (const [width, height] of [
    [1280, 660],
    [840, 480],
    [375, 650],
    [320, 500],
  ]) {
    await car.setViewportSize({ width, height })
    assert.equal(await car.isVisible('header'), false)
    await car.tap('#viewport', { position: { x: 60, y: 120 } })
    if (await car.isVisible('#zoom')) await car.tap('#fold')
    assert.equal(await car.isVisible('#zoom'), false)
    assert.equal(await car.isVisible('#desktops'), true)
    await car.tap('#fold')
    assert.equal(await car.isVisible('#stop'), true)
    const dock = await car.locator('#dock').boundingBox()
    assert.ok(dock.x >= 0 && dock.x + dock.width <= width && dock.y + dock.height <= height)
    assert.ok(dock.height <= 68)
    await car.tap('#toggle')
    assert.equal(await car.isVisible('#chat'), true)
    assert.deepEqual(await car.locator('#image').boundingBox(), { x: 0, y: 0, width, height })
    await car.tap('#hide')
    assert.deepEqual(await car.locator('#image').boundingBox(), { x: 0, y: 0, width, height })
  }
  await car.setViewportSize({ width: 1180, height: 720 })
  if (await car.isVisible('#full')) {
    await car.tap('#full')
    await car.waitForFunction(() => document.fullscreenElement !== null)
    await car.tap('#full')
    await car.waitForFunction(() => document.fullscreenElement === null)
  }
  await car.waitForSelector('#dock.folded', { timeout: 8500 })
  await car.screenshot({ path: 'artifacts/collapsed-otp.png' })
  await car.tap('#fold')
  await car.tap('#stop')
  await mac.waitForSelector('#retry')
  await verify()
})

test('email sign-in uses a native code field and supports errors, sign-out and legacy URL cleanup', async (t) => {
  const { inbox, admin } = await setup(t, port)
  const chrome = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => chrome.close())
  const car = await chrome.newPage({ hasTouch: true, viewport: { width: 1100, height: 650 } })
  car.setDefaultTimeout(5000)
  await car.goto(url + '/#' + 'x'.repeat(22))
  await car.waitForSelector('#login')
  assert.equal(car.url(), url + '/')
  assert.equal(await car.getAttribute('html', 'lang'), 'en')
  assert.equal(await car.textContent('#heading'), 'Sign in with email')
  assert.equal(await car.getAttribute('#code', 'aria-label'), 'Six-digit code')
  assert.equal(await car.locator('#hash, #pad, #scene b').count(), 0)
  assert.doesNotMatch(await car.textContent('#setup'), /parked in P/i)
  await car.screenshot({ path: 'artifacts/sign-in-otp.png' })
  await car.fill('#email', owner)
  await car.tap('#login button')
  await car.waitForSelector('#code')
  const field = car.locator('#code')
  assert.equal(await field.getAttribute('inputmode'), 'numeric')
  assert.equal(await field.getAttribute('autocomplete'), 'one-time-code')
  assert.equal(await car.locator('#verify button').count(), 3)
  await car.screenshot({ path: 'artifacts/enter-otp.png' })
  await car.setViewportSize({ width: 375, height: 600 })
  assert.equal(await car.isVisible('#scene'), false)
  const submit = car.locator('#verify .primary')
  const box = await submit.boundingBox()
  assert.ok(box.y + box.height <= 600)
  await field.fill('1a23b4')
  assert.equal(await field.inputValue(), '1234')
  assert.equal(await submit.isDisabled(), true)
  const code = inbox.get(owner)
  assert.ok(code)
  await car.fill('#code', code === '000000' ? '111111' : '000000')
  await car.tap('#verify .primary')
  await car.getByText(/This code is invalid/).waitFor()
  await field.tap()
  await field.pressSequentially(code)
  assert.equal(await submit.isEnabled(), true)
  await field.press('Enter')
  await car.waitForSelector('#empty')
  assert.equal(await car.textContent('#heading'), 'My computers')
  assert.equal(await car.textContent('#link'), 'Link this computer')
  assert.equal((await admin('state')).linked, false)
  await car.reload()
  await car.waitForSelector('#dashboard')
  await car.tap('#logout')
  await car.waitForSelector('#login')
  assert.equal(
    (await car.context().cookies()).some((c) => c.name.startsWith('dive_local_')),
    false
  )
})

test('separate Mac port, account isolation and global sign-out', async (t) => {
  const { login } = await setup(t, port, { linkPort: 14920 })
  const remote = await setup(t, 14920, { remoteHub: url })
  remote.presence()
  const chrome = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  t.after(() => chrome.close())
  const first = await chrome.newPage()
  const second = await chrome.newPage({ hasTouch: true })
  const other = await chrome.newPage()
  for (const page of [first, second, other]) page.setDefaultTimeout(9000)
  await login(first)
  await link(first, 'Other computer')
  await login(other, 'other@example.test')
  await other.waitForSelector('#empty')
  assert.equal(await other.locator('.computer').count(), 0)
  // The server checks ownership even if a different viewer knows the test Mac ID.
  const id = await first.evaluate(async () => {
    const { api } = await import('/login.js')
    return (await api('/api/me')).devices[0].id
  })
  const refused = (page) =>
    page.evaluate(
      (id) =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket('ws://' + location.host + '/link')
          const timeout = setTimeout(() => {
            ws.close()
            reject(Error('The server did not reject the connection'))
          }, 3000)
          ws.onopen = () => ws.send(JSON.stringify({ id }))
          ws.onmessage = () => {
            ws.close()
            reject(Error('Unexpected connection'))
          }
          ws.onclose = (e) => {
            clearTimeout(timeout)
            resolve(e.code)
          }
        }),
      id
    )
  assert.equal(await refused(other), 4002)
  assert.equal((await remote.admin('state')).status, 'offline')
  await login(second)
  await second.getByText('Other computer', { exact: true }).waitFor()
  await join(second)
  await second.waitForFunction(
    () => document.querySelector('#heading').textContent === 'Connecting to Mac…'
  )
  const mac = await chrome.newPage()
  await mac.addInitScript(installBridge, 'stream')
  await mac.goto(remote.base + '/mac')
  await second.waitForFunction(() => document.querySelector('#image').width === 1280)
  assert.equal(await refused(first), 4001)
  assert.equal((await remote.admin('state')).status, 'live')
  first.once('dialog', (dialog) => dialog.accept())
  await first.click('#logoutAll')
  await first.waitForSelector('#login')
  await second.waitForSelector('#retry')
  await second.click('#retry')
  await second.waitForSelector('#login')
  assert.equal((await remote.admin('state')).linked, true)
  await other.reload()
  await other.waitForSelector('#empty')
})
for (const mode of ['direct', 'relay'])
  test('swipes scroll, hold-drag drops once and zoom stays local via ' + mode, async (t) => {
    const { car, mac, verify } = await pair(t, mode)
    await car.waitForFunction(() => document.querySelector('#image').width === 1280)
    const session = await car.context().newCDPSession(car)
    async function swipe(hold = false) {
      const touch = (type, y) =>
        session.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x: 590, y }] : [] })
      await touch('touchStart', 460)
      if (hold) await car.waitForSelector('#image.dragging')
      await touch('touchMove', 360)
      await touch('touchMove', 240)
      await touch('touchEnd')
      await car.waitForTimeout(200)
    }
    await swipe()
    const gestures = () => mac.evaluate(() => window.gestures)
    const moves = await gestures()
    assert.ok(moves.length > 0)
    assert.ok(moves.every((m) => m.kind === 'scroll' && m.dy < 0))
    assert.equal(
      moves.reduce((sum, m) => sum + m.dy, 0),
      -220
    )
    await swipe(true)
    await mac.waitForFunction(() => window.gestures.some((m) => m.kind === 'drag'))
    const last = (await gestures()).at(-1)
    assert.equal(last.kind, 'drag')
    assert.ok(last.endY < last.y)
    await car.mouse.move(590, 360)
    await car.mouse.wheel(0, 128)
    await mac.waitForFunction(() => window.gestures.at(-1)?.dy === -128)
    await mac.evaluate(() => {
      window.holdDesktops = true
    })
    await car.tap('#desktops')
    await mac.waitForFunction(() => window.desktops === 1)
    const button = car.locator('#desktops')
    const color = () => button.evaluate((el) => getComputedStyle(el).backgroundColor)
    await car.waitForSelector('#desktops:not([aria-busy])')
    assert.equal(await button.getAttribute('aria-pressed'), 'false')
    assert.notEqual(await color(), 'rgb(62, 106, 225)')
    await mac.evaluate(() => {
      window.showingDesktops = true
    })
    await car.waitForSelector('#desktops[aria-pressed=true]')
    await car.waitForTimeout(800)
    assert.equal(await color(), 'rgb(62, 106, 225)')
    await mac.evaluate(() => {
      window.showingDesktops = false
    })
    await car.waitForSelector('#desktops[aria-pressed=false]')
    assert.notEqual(await color(), 'rgb(62, 106, 225)')
    const before = await gestures()
    await car.tap('#zoom')
    await swipe()
    await car.tap('#zoom')
    await car.tap('#pointer')
    await swipe()
    await car.tap('#desktops')
    await car.getByText('Enable clicks to use Mission Control.').waitFor()
    assert.equal(await mac.evaluate(() => window.desktops), 1)
    assert.deepEqual(await gestures(), before)
    assert.deepEqual(await mac.evaluate(() => window.clicks), [])
    await verify()
  })
test('the viewer explains a disabled display preference without requesting a change', async (t) => {
  const { mac, car } = await pair(t, 'displayOff')
  await car.tap('#singleDisplay')
  await car.getByText(/open Dive → Settings → Display/).waitFor()
  assert.equal(await mac.evaluate(() => window.switches), 0)
})
test('display mode switches in the same stream and clears on exit', async (t) => {
  const { mac, car, verify } = await pair(t, 'display')
  await car.tap('#singleDisplay')
  await car.waitForSelector('#singleDisplay[aria-pressed=true]:enabled')
  await car.tap('#singleDisplay')
  await car.waitForSelector('#singleDisplay[aria-pressed=false]:enabled')
  assert.equal(await mac.evaluate(() => window.switches), 2)
  await verify()
  await car.tap('#stop')
  await car.waitForSelector('#retry')
  assert.equal(await car.isVisible('#singleDisplay'), false)
})

test('a live relay upgrades to direct without restarting capture', async (t) => {
  const { mac, car, frames, verify } = await pair(t, 'recoverRTC')
  await car.waitForFunction(() =>
    document.querySelector('#stats').textContent.includes('Relay · E2EE')
  )
  await car.waitForFunction(() =>
    document.querySelector('#stats').textContent.includes('WebRTC · E2EE')
  )
  assert.match(await car.textContent('#rtcDetails'), /Recovered 1/)
  const before = frames.length
  await car.tap('#toggle')
  await car.fill('#message', 'Hello from the Tesla')
  await car.tap('#talk button')
  await mac.getByText('Hello from the Tesla', { exact: true }).waitFor()
  await car.waitForTimeout(1200)
  assert.equal(frames.length, before)
  await verify()
})

test('a failed probe leaves Relay usable until the next probe succeeds', async (t) => {
  const { mac, car, verify } = await pair(t, 'retryTwice')
  await car.waitForFunction(() => Number(localStorage.getItem('dive:rtc:failed')) >= 2)
  assert.match(await car.textContent('#stats'), /Relay/)
  await car.tap('#toggle')
  await car.fill('#message', 'Hello from the Tesla')
  await car.tap('#talk button')
  await mac.getByText('Hello from the Tesla', { exact: true }).waitFor()
  await car.waitForFunction(
    () => document.querySelector('#stats').textContent.includes('WebRTC'),
    null,
    { timeout: 16000 }
  )
  await verify()
})

test('a direct channel opening after twelve seconds beats Relay', async (t) => {
  const { car, verify } = await pair(t, 'delayedRTC')
  await car.waitForFunction(
    () => document.querySelector('#stats').textContent.includes('WebRTC'),
    null,
    { timeout: 20000 }
  )
  await car.tap('#toggle')
  await car.tap('#rtcInfo summary')
  await car.locator('#rtcDetails').waitFor()
  const details = await car.textContent('#rtcDetails')
  assert.match(details, /Direct 1 · Relay 0/)
  assert.doesNotMatch(details, /\d+\.\d+\.\d+\.\d+/)
  await verify()
})

async function streamSamples(car) {
  return car.evaluate(
    () =>
      new Promise((resolve) => {
        const stats = document.querySelector('#stats')
        const values = []
        const observer = new MutationObserver(() => {
          values.push(stats.textContent)
          if (values.length === 5) {
            observer.disconnect()
            resolve(values)
          }
        })
        observer.observe(stats, { childList: true })
        setTimeout(() => resolve(values), 7500)
      })
  )
}

test('mobile WebRTC fills a long round trip without building a frame backlog', async (t) => {
  const { car, verify } = await pair(t, 'mobileRTC')
  await car.waitForFunction(() => document.querySelector('#stats').textContent.includes('WebRTC'))
  const samples = await streamSamples(car)
  assert.equal(samples.length, 5)
  const rates = samples.slice(-3).map((s) => Number(s.match(/([0-9.]+) fps/)[1]))
  t.diagnostic(samples.join(' / '))
  assert.ok(rates.reduce((a, b) => a + b) / rates.length > 12)
  assert.ok(samples.every((s) => Number(s.match(/(\d+) ms/)[1]) < 410))
  await verify()
})

test('slow capture backs off to two pending frames when extra requests add lag', async (t) => {
  const { car, verify } = await pair(t, 'slowCapture')
  await car.waitForFunction(() => document.querySelector('#stats').textContent.includes('WebRTC'))
  const samples = await streamSamples(car)
  assert.equal(samples.length, 5)
  // At 150 ms per capture three queued requests would take at least 450 ms.
  assert.ok(samples.slice(-2).every((s) => Number(s.match(/(\d+) ms/)[1]) < 390))
  await verify()
})

test('static desktops reuse the image and resume drawing when content changes', async (t) => {
  const { mac, car, verify } = await pair(t, 'static')
  await car.waitForFunction(() => document.querySelector('#stats').textContent.includes('WebRTC'))
  const snapshot = () => car.evaluate(() => document.querySelector('#image').toDataURL())
  const first = await snapshot()
  await car.waitForTimeout(450)
  assert.equal((await snapshot()) === first, true)
  assert.ok(await mac.evaluate(() => window.repeats > 3))
  await mac.evaluate(() => {
    window.moving = true
  })
  await car.waitForFunction(
    (before) => document.querySelector('#image').toDataURL() !== before,
    first
  )
  await verify()
})
