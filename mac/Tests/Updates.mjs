// SPDX-License-Identifier: GPL-3.0-only
// Run after building the app. Probe a loopback feed with a throwaway key, never the release key.
import { createServer } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const dir = mkdtempSync(resolve('artifacts/probe-'))
const app = dir + '/Probe.app/Contents'
const sdk = dir + '/sdk'
let feed
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/xml', 'Cache-Control': 'no-store' })
  res.end(feed)
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  execFileSync('sh', ['mac/sparkle.sh', sdk])
  const info = JSON.parse(
    execFileSync('plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      'artifacts/Tesla Dive.app/Contents/Info.plist',
    ])
  )
  assert.match(
    info.SUFeedURL,
    /^https:\/\/downloads\.tesladive\.ai\/mac\/(arm64|x86_64)\/appcast\.xml$/
  )
  assert.equal(Buffer.from(info.SUPublicEDKey, 'base64').length, 32)
  for (const key of [
    'SURequireSignedFeed',
    'SUVerifyUpdateBeforeExtraction',
    'SUEnableAutomaticChecks',
    'SUAutomaticallyUpdate',
  ])
    assert.equal(info[key], true)
  const { privateKey } = generateKeyPairSync('ed25519')
  const key = privateKey.export({ format: 'jwk' })
  Object.assign(info, {
    CFBundleIdentifier: 'local.tesladive.probe.' + process.pid,
    CFBundleExecutable: 'Probe',
    CFBundleVersion: '2',
    SUFeedURL: origin + '/appcast.xml',
    SUPublicEDKey: Buffer.from(key.x, 'base64url').toString('base64'),
    SUEnableAutomaticChecks: false,
    SUAutomaticallyUpdate: false,
  })
  mkdirSync(app + '/MacOS', { recursive: true })
  writeFileSync(app + '/Info.plist', JSON.stringify(info))
  execFileSync('plutil', ['-convert', 'xml1', app + '/Info.plist'])
  const probe = app + '/MacOS/Probe'
  execFileSync('swiftc', [
    '-F',
    sdk,
    '-framework',
    'Sparkle',
    '-Xlinker',
    '-rpath',
    '-Xlinker',
    sdk,
    'mac/Updates.swift',
    'mac/Tests/UpdateProbe.swift',
    '-o',
    probe,
  ])
  for (const [version, result] of [
    [3, 'available 3'],
    [2, 'current'],
    [1, 'current'],
    [4, 'rejected'],
  ]) {
    const xml = dir + '/appcast.xml'
    writeFileSync(
      xml,
      `<?xml version="1.0" encoding="utf-8"?>
      <rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
      <channel><title>Probe</title><item><title>Test</title>
      <sparkle:version>${version}</sparkle:version>
      <enclosure url="${origin}/test.zip" length="42" type="application/octet-stream"/>
      </item></channel></rss>`
    )
    execFileSync(sdk + '/bin/sign_update', ['--ed-key-file', '-', xml], {
      input: Buffer.from(key.d, 'base64url').toString('base64'),
    })
    feed = readFileSync(xml, 'utf8')
    if (version === 4) feed = feed.replace('Test', 'Changed')
    const { stdout } = await promisify(execFile)(probe, [], { timeout: 15000 })
    assert.ok(stdout.trim().startsWith(result), stdout)
    console.log('Feed version', version, stdout.trim())
  }
} finally {
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
