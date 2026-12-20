// SPDX-License-Identifier: GPL-3.0-only
import { testDirectory } from './temp.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs'
import { mailConfig, launchOptions } from '../config.js'
import { random } from '../store.js'

function fixture(t) {
  const dir = testDirectory(t)
  const file = dir + '/.env'
  const key = 're_' + 'fixture'.repeat(3)
  writeFileSync(
    file,
    'RESEND_API_KEY=' +
      key +
      '\nRESEND_FROM=dive@example.test\nDIVE_EMAILS=ONE@example.test, two@example.test\nOTHER=unused\n',
    { mode: 0o600 }
  )
  return { file, key }
}

test('only mail settings are read from the private file and environment overrides take priority', (t) => {
  const { file, key } = fixture(t)
  const from = 'dive@example.test'
  const emails = ['one@example.test', 'two@example.test']
  const environment = {}
  assert.deepEqual(mailConfig(file, environment), { key, from, emails })
  assert.deepEqual(environment, {})
  const override = 're_' + 'override'.repeat(3)
  assert.deepEqual(mailConfig(file, { RESEND_API_KEY: override }), { key: override, from, emails })
  assert.deepEqual(mailConfig(file + '.missing', { RESEND_API_KEY: override, RESEND_FROM: from }), {
    key: override,
    from,
    emails: undefined,
  })
  assert.throws(() => mailConfig(file, { DIVE_EMAILS: 'invalid' }), /DIVE_EMAILS/)
  assert.throws(
    () => mailConfig(file, { RESEND_API_KEY: 'invalid' }),
    /^Error: Check the Resend configuration\.$/
  )
})

test('rejects public files, symlinks and oversized files without disclosing values', (t) => {
  const { file } = fixture(t)
  const denied = /^Error: Check the Tesla Dive \.env file and its permissions \(600\)\.$/
  chmodSync(file, 0o644)
  assert.throws(() => mailConfig(file, {}), denied)
  chmodSync(file, 0o600)
  symlinkSync('.env', file + '.link')
  assert.throws(() => mailConfig(file + '.link', {}), denied)
  writeFileSync(file, 'x'.repeat(32769))
  assert.throws(() => mailConfig(file, {}), denied)
})

test('Cloud ignores server configuration and self-hosted agents get only the origin', (t) => {
  const { file } = fixture(t)
  const own = 'https://dive.example'
  const opts = (mode) => launchOptions([mode], { DIVE_SERVER_URL: own }, file)
  assert.deepEqual(opts('--connect'), { dir: '.dive', remoteHub: own })
  assert.equal(opts('--server').serverOnly, true)
  assert.equal(opts('--server').port, 4766)
  assert.equal(opts('--self-host').publicOrigin, own)
  assert.equal(opts('--local').publicOrigin, undefined)
  assert.equal(opts('--quick').quick, true)
  assert.throws(() => launchOptions(['--connect'], {}, file), /DIVE_SERVER_URL/)
  assert.throws(
    () => launchOptions(['--self-host', '--cloud'], {}, file),
    /only one Tesla Dive mode/
  )
  assert.throws(() => mailConfig(file, { RESEND_FROM: 'Name <dive@example.test>' }), /RESEND_FROM/)
  assert.throws(() => mailConfig(file, { RESEND_FROM: '' }), /RESEND_FROM/)
  chmodSync(file, 0o644)
  assert.deepEqual(opts('--cloud'), { dir: '.dive', remoteHub: 'https://dive.stateroom.build' })
  assert.deepEqual(opts('--verify-local'), { port: 14870 })
  assert.throws(() => opts('--self-host'), /permissions/)
})

test('a link key belongs to the hub and never reaches an agent configuration', (t) => {
  const { file } = fixture(t)
  const env = { DIVE_LINK_KEY: random(), DIVE_SERVER_URL: 'https://dive.example' }
  assert.ok(launchOptions(['--server'], env, file).linkKey === env.DIVE_LINK_KEY)
  for (const role of ['--connect', '--cloud', '--agent', '--verify-local'])
    assert.equal('linkKey' in launchOptions([role], env, file), false)
  assert.throws(() => launchOptions(['--local'], { DIVE_LINK_KEY: 'bad' }, file), /DIVE_LINK_KEY/)
})

test('standalone cloud hub keeps the agent issuer and gateway transport settings', (t) => {
  const { file } = fixture(t)
  const env = { DIVE_LINK_KEY: random(), DIVE_DEDICATED_OPERATOR: '1' }
  const operator = launchOptions(['--fixed', '--managed'], env, file)
  const hub = launchOptions(['--cloud-server'], env, file)
  assert.equal(hub.serverOnly, true)
  assert.equal(hub.publicOrigin, launchOptions(['--cloud'], {}, file).remoteHub)
  assert.equal(hub.port, operator.tunnelPort)
  for (const name of ['linkKey', 'linkPort', 'directOnly', 'allowRelay'])
    assert.equal(hub[name], operator[name])
  assert.throws(() => launchOptions(['--cloud-server'], {}, file), /DIVE_LINK_KEY/)
  assert.throws(() => launchOptions(['--cloud-server', '--cloud'], env, file), /only one/)
})
