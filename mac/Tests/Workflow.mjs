// SPDX-License-Identifier: GPL-3.0-only
// From the repository root after building the app: node mac/Tests/Workflow.mjs
import { chromium } from 'playwright-core'
import { setup, owner, join } from '../../test/support.js'
import { spawn, execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const work = mkdtempSync(resolve('artifacts/workflow-'))
const app = 'artifacts/Tesla Dive.app/Contents'
const cleanup = []
const images = {}
async function captureWeb() {
  const { base, inbox, login, admin } = await setup({ after: (fn) => cleanup.push(fn) }, 14879)
  const host = spawn(app + '/MacOS/TeslaDive', ['--attached', '--verify-stream'], {
    stdio: 'ignore',
  })
  cleanup.push(() => host.kill())
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--mute-audio', '--disable-background-networking'],
  })
  cleanup.push(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1080, height: 700 } })
  page.setDefaultTimeout(12000)
  const shot = async (name, target = page) => {
    images[name] = (await target.screenshot({ animations: 'disabled', caret: 'hide' })).toString(
      'base64'
    )
  }
  await page.goto(base)
  await page.fill('#email', owner)
  await shot('email')
  await page.click('#login .primary')
  await page.waitForSelector('#code')
  await shot('otp')
  await page.fill('#code', inbox.get(owner))
  await page.click('#verify .primary')
  await page.waitForSelector('#link')
  await shot('dashboard')
  const opened = page.waitForEvent('popup')
  await page.click('#link')
  const popup = await opened
  assert.equal(new URL(popup.url()).pathname, '/link-computer')
  popup.setDefaultTimeout(12000)
  await popup.setViewportSize({ width: 540, height: 650 })
  await popup.fill('#computerName', 'MacBook Pro')
  await shot('approval', popup)
  await popup.click('#enrollment .primary')
  await page.getByText('MacBook Pro', { exact: true }).waitFor()
  const car = await browser.newPage({ hasTouch: true, viewport: { width: 1200, height: 720 } })
  car.setDefaultTimeout(12000)
  await login(car)
  await car.waitForFunction(() => document.querySelector('.computer .primary')?.disabled === false)
  await shot('car', car)
  await join(car)
  await car.waitForFunction(() => document.querySelector('#image').width === 640)
  assert.equal((await admin('state')).status, 'live')
  await shot('stream', car)
  await car.click('#stop')
  await car.waitForSelector('#retry')
  assert.equal((await admin('state')).status, 'offline')
  await shot('end', car)
}

try {
  for (const file of ['Dive.icns', 'cabin.webp', 'tesla-dive.svg'])
    copyFileSync(app + '/Resources/' + file, work + '/' + file)
  execFileSync(
    'swiftc',
    [
      'mac/Access.swift',
      'mac/PermissionHelper.swift',
      'mac/Setup.swift',
      'mac/VoiceSetup.swift',
      'mac/Tests/SetupTests.swift',
      '-o',
      work + '/preview',
    ],
    { stdio: 'inherit' }
  )
  execFileSync(work + '/preview', ['--preview'], { cwd: work, stdio: 'inherit' })
  await captureWeb()
  const template = readFileSync('mac/Tests/Workflow.html', 'utf8')
  const output = template
    .replace('<!--mark-->', readFileSync('mac/Brand/tesla-dive.svg', 'utf8'))
    .replaceAll(
      /@@([\w-]+)@@/g,
      (_, name) =>
        'data:image/png;base64,' +
        (images[name] ?? readFileSync(work + '/' + name + '.png').toString('base64'))
    )
  writeFileSync('artifacts/Tesla Dive - Onboarding.html', output)
} finally {
  for (const fn of cleanup.reverse()) await fn()
  rmSync(work, { recursive: true, force: true })
}
