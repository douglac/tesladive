// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { accounts } from '../accounts.js'
import { deploymentKey } from '../config.js'
import { random, linkStore } from '../store.js'
import { testDirectory } from './temp.js'

function oldInstallation(t) {
  const root = testDirectory(t),
    dir = root + '/.dive'
  const origin = 'https://dive.example',
    email = 'user@example.test'
  const previous =
    'RESEND_API_KEY=re_' + random() + '\nRESEND_FROM=dive@example.test\nDIVE_SERVER_URL=' + origin
  const config = root + '/.env'
  writeFileSync(config, previous, { mode: 0o600 })
  mkdirSync(dir, { mode: 0o700 })
  const save = (name, data) =>
    writeFileSync(dir + '/' + name, JSON.stringify(data), { mode: 0o600 })
  const id = random(),
    secret = random()
  const device = {
    id,
    email,
    name: 'Office',
    credential: createHash('sha256').update(secret).digest('hex'),
  }
  save('deliveries.json', [])
  save('screen-login-attempts.json', [5, 6])
  save('devices.json', [device])
  save('computer.json', { email, id, secret, name: device.name, issuer: 'http://127.0.0.1:4765' })
  const run = (action, pass = true) => {
    const args = [resolve('scripts/upgrade-links.js'), action]
    if (action !== '--create-key') args.push('--self-host')
    const result = spawnSync(process.execPath, args, { cwd: root, env: {}, encoding: 'utf8' })
    assert.equal(result.status, pass ? 0 : 1)
    for (const privateValue of [email, id, secret, device.credential, device.name, origin])
      assert.ok(![result.stdout, result.stderr].some((s) => s.includes(privateValue)))
  }
  return { run, save, origin, dir, config, device, previous }
}

test('upgrade verifies the Mac before erasing legacy data and preserves private configuration', (t) => {
  const { run, dir, config, origin, device, previous } = oldInstallation(t)
  const list = () => readdirSync(dir).sort()
  const before = list()
  run('--check')
  run('--migrate', false)
  run('--remove-legacy', false)
  assert.deepEqual(list(), before)
  run('--create-key')
  assert.equal(statSync(config).mode & 0o777, 0o600)
  assert.ok(readFileSync(config, 'utf8').startsWith(previous + '\n'))
  const linkKey = deploymentKey(config, {})
  assert.ok(linkKey)
  run('--create-key', false)
  assert.ok(deploymentKey(config, {}) === linkKey)
  run('--migrate')
  const key = linkStore(dir, origin).get()
  assert.ok(key)
  run('--migrate')
  assert.ok(linkStore(dir, origin).get() === key)
  const hub = accounts({ linkKey, issuer: origin, emails: [device.email] })
  assert.ok(hub.device(key)?.id === device.id)
  assert.equal(list().length, 5)
  run('--remove-legacy')
  assert.deepEqual(list(), ['computer.key'])
  const record = readFileSync(dir + '/computer.key', 'utf8')
  assert.ok(
    ![device.id, device.email, device.name, device.credential, origin, linkKey].some((v) =>
      record.includes(v)
    )
  )
  assert.ok(linkStore(dir, origin).get() === key)
})

test('upgrade refuses mismatches, extra enrollments, malformed files and links', (t) => {
  const { run, dir, config, save, device } = oldInstallation(t)
  run('--create-key')
  for (const data of [
    [],
    [device, device],
    [{ ...device, credential: random() }],
    [{ ...device, email: 'other@example.test' }],
  ]) {
    save('devices.json', data)
    run('--migrate', false)
    run('--remove-legacy', false)
    assert.equal(readdirSync(dir).length, 4)
  }
  writeFileSync(dir + '/devices.json', 'invalid ' + device.email)
  run('--check', false)
  save('devices.json', [device])
  run('--migrate')
  save('devices.json', [{ ...device, id: random() }])
  run('--remove-legacy', false)
  assert.equal(readdirSync(dir).length, 5)
  save('devices.json', [device])
  const another = testDirectory(t)
  mkdirSync(another + '/.dive')
  symlinkSync(resolve(config), another + '/.dive/computer.key')
  assert.throws(() => linkStore(another + '/.dive', 'https://example.test'))
})
