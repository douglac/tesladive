// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { dashboard } from '../dashboard.js'
import { chromium } from 'playwright-core'
import { totp } from '../authenticator.js'
import { createService } from '../server.js'

test('Next site and Dive hub share the session and pair only after local approval', async (t) => {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  let now = 1800000000000
  let code
  const hub = createService({
    port,
    clock: () => now,
    send: async (_, value) => {
      code = value
    },
    serveWeb: await dashboard(),
  })
  hub.listen(port, '127.0.0.1')
  await once(hub, 'listening')
  t.after(() => hub.close())
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const base = 'http://127.0.0.1:' + port
  await page.goto(base + '/')
  assert.equal(page.url(), base + '/app')
  for (const path of [
    '/pricing',
    '/app/.env',
    '/app/media/server.js',
    '/app/_next/static/missing.js',
  ])
    assert.equal((await page.request.get(base + path)).status(), 404)
  const email = page.locator('#email')
  // Simulate a browser autofill without input/change events.
  await email.evaluate((field) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
      field,
      'driver@example.com'
    )
  })
  const beforePairing = await email.boundingBox()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.locator('#otp:focus').waitFor()
  assert.match(await page.locator('dialog[open]').innerText(), /driver@example\.com/)
  assert.deepEqual(await email.boundingBox(), beforePairing)
  assert.ok(await page.locator('.pair-modal').evaluate((el) => el.matches(':modal')))
  assert.ok(code)
  await page.locator('#otp').fill(code === '000000' ? '111111' : '000000')
  await page.getByText('Verify', { exact: true }).click()
  await page.getByText(/Invalid or expired/).waitFor()
  await page.locator('#otp').fill(code)
  await page.evaluate(() => {
    window.addEventListener(
      'pagehide',
      () => {
        const button = document.querySelector('.verify')
        const otp = document.querySelector('#otp')
        sessionStorage.setItem(
          'test:locked',
          String(button.disabled && button.textContent === 'Checking…' && otp.value.length === 6)
        )
      },
      { once: true }
    )
  })
  await page.getByText('Verify', { exact: true }).click()
  await page.getByText('Pair your first Mac').waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('test:locked')), 'true')
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: /Pair this Mac/ }).click()
  const approval = await popup
  await approval.locator('#computerName').fill('Test Mac')
  assert.equal(await page.locator('.computer').count(), 0)
  await approval.getByText('Link Mac', { exact: true }).click()
  await page.locator('.computer strong').getByText('Test Mac').waitFor()
  await page.reload()
  await page.getByText('Test Mac').waitFor()
  // Mark the isolated in-memory agent available, without requesting any screen capture.
  await page.request.post(base + '/state', {
    headers: { Origin: base, 'X-Dive': 'local', 'X-Dive-Availability': 'online' },
    data: {},
  })
  await page.reload()
  await page.getByText('Available', { exact: true }).waitFor()
  const socket = page.waitForEvent('websocket', (ws) => ws.url().endsWith('/link'))
  const connect = page.getByRole('button', { name: 'Connect', exact: true })
  await connect.evaluate((button) => {
    const width = button.offsetWidth
    const observer = new MutationObserver(() => {
      if (button.getAttribute('aria-busy') !== 'true') return
      const spinner = getComputedStyle(button, '::after')
      if (button.disabled && button.offsetWidth === width && spinner.content !== 'none')
        sessionStorage.setItem('test:loading', 'shown')
      observer.disconnect()
    })
    observer.observe(button, { attributes: true })
  })
  await connect.click()
  await socket
  await page.locator('link[href="/app/media/viewer.css"]').waitFor({ state: 'attached' })
  assert.equal(new URL(page.url()).pathname, '/stream')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('test:loading')), 'shown')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('dive:view')), null)
  await page.reload()
  await page.waitForURL(base + '/app')
  const car = await browser.newPage({ storageState: await page.context().storageState() })
  await car.addInitScript(() =>
    Object.defineProperty(navigator, 'userAgent', { value: 'Tesla/2026' })
  )
  await car.goto(base + '/index.html')
  await car.waitForURL(base + '/app')
  await car.getByRole('button', { name: 'Connect', exact: true }).waitFor()
  assert.equal(await car.locator('.link-mac, .unlink, .add-mac').count(), 0)
  await car.close()
  page.on('dialog', (d) => d.accept())
  await page.getByLabel('Unlink Test Mac').click()
  await page.getByText('Pair your first Mac').waitFor()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByText('Set up authenticator', { exact: true }).click()
  await page.locator('.security svg').waitFor()
  const secret = await page.locator('.security details code').textContent()
  const bits = [...secret]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)))
  const current = () => totp(key, Math.floor(now / 30000))
  await page.locator('.security input[type=checkbox]').check()
  await page.locator('.security input[name=code]').fill(current())
  await page.getByText('Verify and turn on').click()
  await page.getByText('Two-factor authentication is on.').waitFor()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  now += 30000
  const second = await browser.newPage()
  second.setDefaultTimeout(8000)
  await second.goto(base + '/app')
  await second.fill('#email', 'driver@example.com')
  await second.getByRole('button', { name: 'Sign in', exact: true }).click()
  await second.locator('#otp:focus').waitFor()
  await second.fill('#otp', code)
  await second.getByText('Verify', { exact: true }).click()
  await second.getByRole('heading', { name: 'Authenticator code' }).waitFor()
  assert.equal((await second.context().cookies()).length, 0)
  await second.fill('#otp', current())
  await second.getByText('Verify', { exact: true }).click()
  await second.getByText('Pair your first Mac').waitFor()
  now += 30000
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.locator('.security input[name=code]').fill(current())
  await page.getByText('Turn off 2FA').click()
  await page.getByText('Two-factor authentication is off.').waitFor()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await second.reload()
  await second.locator('#email').waitFor()
  await page.getByText('Sign out', { exact: true }).click()
  await page.waitForURL(base + '/app')
  await page.locator('#email').waitFor()
  assert.deepEqual(errors, [])
})

test('Cloud pairing stays on tesladive.ai and requires local approval', async (t) => {
  const { readFile } = await import('node:fs/promises')
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const context = await browser.newContext()
  const email = 'driver@example.test'
  let enrolled = false
  let approved = false
  const local = 'http://127.0.0.1:4765'
  await context.route('**/*', async (route) => {
    const req = route.request()
    const { origin, pathname } = new URL(req.url())
    if (origin === 'https://tesladive.ai') {
      if (pathname === '/app') return route.fulfill({ path: '.next/server/app/index.html' })
      if (pathname === '/app/media/tesla-dive-white.svg')
        return route.fulfill({ path: 'public/media/tesla-dive-white.svg' })
      if (pathname.startsWith('/app/_next/static/'))
        return route.fulfill({
          path: '.next/static/' + pathname.slice('/app/_next/static/'.length),
        })
      if (pathname === '/api/me')
        return route.fulfill({
          json: { email, devices: [{ id: 'first', name: 'First Mac', status: 'offline' }] },
        })
      if (pathname === '/api/enroll') {
        enrolled = true
        return route.fulfill({ json: { email, grant: 'fixture' } })
      }
    }
    if (origin === local) {
      if (pathname === '/link-computer') {
        const html = await readFile('../web/index.html', 'utf8')
        return route.fulfill({
          contentType: 'text/html',
          body: html
            .replace('ROLE', 'link')
            .replace('HUB_ORIGIN', 'https://dive.stateroom.build')
            .replace('LOCAL_ORIGIN', local),
        })
      }
      if (pathname === '/state') return route.fulfill({ json: { linked: false, name: 'Test Mac' } })
      if (pathname === '/attach') {
        approved = req.postDataJSON().grant === 'fixture'
        return route.fulfill({ json: { ok: true } })
      }
      if (/^\/[a-z-]+\.(js|css)$/.test(pathname))
        return route.fulfill({ path: '../web' + pathname })
    }
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.goto('https://tesladive.ai/app')
  await page.getByRole('button', { name: /Pair another Mac/ }).click()
  await page.getByRole('dialog', { name: 'Pair another Mac' }).waitFor()
  assert.equal(page.url(), 'https://tesladive.ai/app')
  await page.locator('dialog.add-mac img').evaluate((img) => img.decode())
  assert.equal(context.pages().length, 1)
  assert.equal(enrolled, false)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Pair another Mac/ }).click()
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: /Pair this Mac/ }).click()
  const approval = await popup
  approval.setDefaultTimeout(5000)
  await approval.locator('#computerName').waitFor()
  assert.equal(approval.url(), local + '/link-computer')
  assert.equal(enrolled, false)
  const closed = approval.waitForEvent('close')
  await approval.getByText('Link Mac', { exact: true }).click()
  await closed
  assert.ok(enrolled && approved)
})
