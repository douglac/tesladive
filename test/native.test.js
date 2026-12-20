// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'
import { setup, link, join as selectComputer } from './support.js'

for (const relay of [false, true])
  test(
    (relay ? 'Relay' : 'WebRTC') +
      ' the background app receives simulated clicks and edits, streams audio and handles voice without Mac input',
    { timeout: 45000 },
    async (t) => {
      const port = 14879
      // Standard tests must never create a public tunnel or reach a user's server.
      const { admin, login, interrupt } = await setup(t, port, {
        directOnly: true,
        allowRelay: true,
      })
      const app = spawn('./artifacts/Tesla Dive.app/Contents/MacOS/TeslaDive', [
        '--attached',
        '--verify-stream',
      ])
      t.after(() => app.kill())
      let received = 0,
        syntheticEdits = 0,
        scrolls = 0,
        drags = 0,
        syntheticClicks = 0
      app.stdout.on('data', (chunk) => {
        received += chunk.toString().match(/PCM received/g)?.length || 0
        scrolls += chunk.toString().match(/Synthetic scroll received/g)?.length || 0
        drags += chunk.toString().match(/Synthetic drag received/g)?.length || 0
        syntheticClicks += chunk.toString().match(/Synthetic click received/g)?.length || 0
        syntheticEdits += chunk.toString().match(/Synthetic edit received/g)?.length || 0
      })
      app.stderr.resume()
      const browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
        args: ['--mute-audio', '--disable-background-networking'],
      })
      t.after(() => browser.close())
      const first = await browser.newPage()
      first.setDefaultTimeout(10000)
      await login(first)
      await link(first)
      const car = await browser.newPage({ hasTouch: true })
      car.setDefaultTimeout(11000)
      car.on('pageerror', (e) => console.error(e.name))
      await car.addInitScript(() => {
        window.micStarts = window.played = 0
        const start = AudioBufferSourceNode.prototype.start
        AudioBufferSourceNode.prototype.start = function (...args) {
          if (this.buffer?.getChannelData(0).some((v) => Math.abs(v) > 0.05)) window.played++
          return start.apply(this, args)
        }
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          value: async () => {
            window.micStarts++
            const fake = new AudioContext({ sampleRate: 24000 })
            const output = fake.createMediaStreamDestination()
            const generator = fake.createOscillator()
            generator.connect(output)
            generator.start()
            await fake.resume()
            window.micTrack = output.stream.getAudioTracks()[0]
            return output.stream
          },
        })
      })
      if (relay)
        await car.addInitScript(() => {
          window.RTCPeerConnection = undefined
        })
      async function join() {
        await selectComputer(car)

        try {
          await car.waitForFunction(() => document.querySelector('#image').width === 640)
        } catch (e) {
          t.diagnostic(
            (await admin('state')).status +
              ' / ' +
              (await car.textContent('#heading')) +
              ' / ' +
              (await car.textContent('#hint'))
          )
          throw e
        }
        assert.equal((await admin('state')).status, 'live')
        assert.equal(await car.isVisible('#dashboard'), false)
        assert.equal(await car.getAttribute('#mic', 'aria-pressed'), 'false')
      }
      await login(car)
      await join()
      assert.equal(await car.getAttribute('#pointer', 'aria-pressed'), 'true')
      await car.waitForFunction(() => document.querySelector('#image').width > 1)
      await car.tap('#desktops')
      await car.waitForSelector('#desktops:not([aria-busy])')
      assert.equal(await car.isVisible('#clickStatus'), false)
      assert.equal(syntheticClicks, 0)
      await car.tap('#singleDisplay')
      await car.waitForSelector('#singleDisplay[aria-pressed=true]:enabled')
      await car.tap('#singleDisplay')
      await car.waitForSelector('#singleDisplay[aria-pressed=false]:enabled')
      await car.waitForTimeout(250)
      await car.mouse.move(520, 350)
      await car.mouse.wheel(0, 125)
      await car.waitForTimeout(180)
      await car.mouse.down()
      await car.waitForSelector('#image.dragging')
      await car.mouse.move(520, 250)
      await car.mouse.up()
      const gestureStart = Date.now()
      while ((!drags || !scrolls) && Date.now() - gestureStart < 3000) await car.waitForTimeout(50)
      assert.equal(scrolls, 1)
      assert.equal(drags, 1)
      assert.equal(syntheticClicks, 0)
      await car.waitForTimeout(160)
      await car.tap('#image')
      await car.waitForSelector('#clickMarker.sent', { state: 'attached' })
      assert.equal(syntheticClicks, 1)
      await car.waitForFunction(() => window.played > 3)
      assert.equal(await car.isVisible('#typeBar'), false)
      await car.waitForTimeout(150)
      await car.touchscreen.tap(640, 96)
      await car.waitForSelector('#macText:focus')
      await car.keyboard.insertText('Synthetic text')
      await car.keyboard.press('Backspace')
      await car.keyboard.press('Enter')
      const editing = Date.now()
      while (syntheticEdits < 3 && Date.now() - editing < 3000) await car.waitForTimeout(50)
      assert.equal(syntheticEdits, 3)
      assert.equal(await car.inputValue('#macText'), '')
      await car.tap('#textClose')
      assert.equal(await car.isVisible('#typeBar'), false)
      assert.equal(await car.evaluate(() => window.micStarts), 0)
      await car.tap('#mic')
      await car.locator('#mic[aria-pressed=true]').waitFor()
      const started = Date.now()
      while (received < 4 && Date.now() - started < 9000) await car.waitForTimeout(100)
      if (received < 4)
        t.diagnostic(
          (await admin('state')).status +
            ' / ' +
            (await car.textContent('#soundStatus')) +
            ' / ' +
            (await car.textContent('#heading'))
        )
      assert.ok(received > 3, 'The app should receive PCM from the synthetic microphone')
      t.diagnostic(
        'Four voice blocks arrived in ' +
          (Date.now() - started) +
          ' ms after microphone activation.'
      )
      await car.tap('#fold')
      assert.equal(await car.isVisible('#zoom'), false)
      assert.equal(await car.isVisible('#mic'), true)
      await car.tap('#mic')
      assert.equal(await car.evaluate(() => window.micTrack.readyState), 'ended')
      assert.equal(await car.isVisible('#mic'), false)
      await car.tap('#fold')
      await car.waitForTimeout(350)
      const paused = received
      await car.waitForTimeout(400)
      assert.equal(received, paused)
      assert.match(await car.textContent('#stats'), relay ? /Relay · E2EE/ : /WebRTC · E2EE/)
      t.diagnostic('Audio received in both directions. ' + (await car.textContent('#stats')))
      await car.tap('#mic')
      await car.waitForFunction(
        () => window.micStarts === 2 && window.micTrack.readyState === 'live'
      )
      await car.tap('#singleDisplay')
      await car.waitForSelector('#singleDisplay[aria-pressed=true]:enabled')
      const lost = Date.now()
      interrupt('/link')
      await car.getByRole('heading', { name: 'Reconnecting…' }).waitFor()
      assert.equal(await car.evaluate(() => window.micTrack.readyState), 'ended')
      await car.waitForFunction(() => document.querySelector('#image').width === 640)
      t.diagnostic('First fresh frame after socket loss in ' + (Date.now() - lost) + ' ms.')
      assert.equal((await admin('state')).status, 'live')
      assert.equal(await car.getAttribute('#mic', 'aria-pressed'), 'false')
      assert.equal(await car.getAttribute('#singleDisplay', 'aria-pressed'), 'false')
      assert.equal(await car.evaluate(() => window.micStarts), 2)
      assert.equal(syntheticClicks, 2)
      assert.equal(syntheticEdits, 3)
      const played = await car.evaluate(() => window.played)
      await car.waitForFunction((old) => window.played > old + 3, played)
      await car.click('#stop')
      await car.waitForSelector('#retry')
      await car.waitForTimeout(500)
      await car.reload()
      await join()
      assert.equal(syntheticClicks, 2)
      assert.equal(await car.isVisible('#typeBar'), false)
      await car.tap('#mic')
      await car.locator('#mic[aria-pressed=true]').waitFor()
      await first.click('.details')
      first.once('dialog', (dialog) => dialog.accept())
      await first.click('.more button')
      await car.waitForSelector('#retry')
      assert.equal(await car.evaluate(() => window.micTrack.readyState), 'ended')
      assert.equal((await admin('state')).status, 'offline')
    }
  )
