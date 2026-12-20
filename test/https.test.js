// SPDX-License-Identifier: GPL-3.0-only
import { testDirectory } from './temp.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import https from 'node:https'
import { readFileSync, readdirSync } from 'node:fs'
import { random } from '../store.js'
import { chromium } from 'playwright-core'
import { link, setup, join } from './support.js'
import { installBridge } from './fixture.js'

test(
  'isolated HTTPS, local linking and a fresh code after restart',
  { timeout: 45000 },
  async (t) => {
    const dir = testDirectory(t)
    const key = dir + '/test.key',
      cert = dir + '/test.pem'
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=dive.example',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' }
    )
    const publicOrigin = 'https://dive.example'
    const options = { publicOrigin, tunnelPort: 14928, dir, linkKey: random() }
    let hub = await setup(t, 14927, options)
    await hub.admin('state', 'online')
    // Simulate TLS termination and tunnel headers on loopback only.
    const edge = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) })
    for (const event of ['request', 'upgrade'])
      edge.on(event, (req, ...rest) => {
        req.headers['x-forwarded-proto'] = 'https'
        req.headers['cf-connecting-ip'] = '192.0.2.88'
        hub.service.tunnel.emit(event, req, ...rest)
      })
    edge.listen(0, '127.0.0.1')
    await once(edge, 'listening')
    t.after(() => edge.close())
    const chrome = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--disable-background-networking',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--no-proxy-server',
        '--host-resolver-rules=MAP dive.example 127.0.0.1:' + edge.address().port,
      ],
    })
    t.after(() => chrome.close())
    const browser = async () => {
      const page = await chrome.newPage({ hasTouch: true, ignoreHTTPSErrors: true })
      page.setDefaultTimeout(8000)
      return page
    }
    const user = await browser()
    await hub.login(user)
    const cookie = (await user.context().cookies()).find((c) => c.name === '__Host-dive')
    assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Strict')
    assert.equal(cookie.expires, -1)
    assert.equal(await user.evaluate(() => document.cookie), '')
    await link(user, 'Living room Mac')
    assert.equal((await hub.admin('state')).linked, true)
    assert.deepEqual(readdirSync(dir).sort(), ['computer.key', 'test.key', 'test.pem'])
    const stored = readFileSync(dir + '/computer.key', 'utf8')
    assert.ok(
      !stored.includes('@') && !stored.includes('Living room') && !stored.includes('https:')
    )
    await new Promise((resolve) => hub.service.close(resolve))
    hub = await setup(t, 14927, options)
    hub.advance(61000)
    hub.presence()
    await user.reload()
    await user.waitForSelector('#login')
    const car = await browser()
    await hub.login(car)
    await car.getByText(/^Mac [\w-]{5}$/).waitFor()
    await join(car)
    await car.waitForFunction(
      () => document.querySelector('#heading').textContent === 'Connecting to Mac…'
    )
    const mac = await browser()
    await mac.addInitScript(installBridge, 'stream')
    await mac.goto(hub.base + '/mac')
    await car.waitForFunction(() => document.querySelector('#image').width === 1280)
    assert.equal((await hub.admin('state')).status, 'live')
    await hub.admin('unlink')
    await car.waitForSelector('#retry')
    await car.click('#retry')
    await car.waitForSelector('#empty')
    assert.equal((await hub.admin('state')).linked, false)
    assert.deepEqual(readdirSync(dir).sort(), ['test.key', 'test.pem'])
  }
)
