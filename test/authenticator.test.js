// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { accounts } from '../accounts.js'
import { totp } from '../authenticator.js'
import { testDirectory } from './temp.js'

test('six-digit RFC 6238 SHA-1 profile', () => {
  const key = Buffer.from('12345678901234567890')
  for (const [time, value] of [
    [59, '287082'],
    [1111111109, '081804'],
    [20000000000, '353130'],
  ]) {
    assert.equal(totp(key, Math.floor(time / 30)), value)
  }
})

test('optional authenticator persists, gates sign-in, revokes other sessions and rejects reused or expired codes', async (t) => {
  let now = 1800000000000,
    otp
  const dir = testDirectory(t)
  const options = {
    dir,
    clock: () => now,
    send: async (_, value) => {
      otp = value
    },
  }
  let auth = accounts(options)
  const email = 'alice@example.test'
  const first = async () => auth.verify(await auth.request(email, 'local'), otp)
  const old = await first()
  const token = await first()
  const grant = auth.enroll(auth.session(old))
  const login = auth.session(token)
  const { recovery } = auth.security(login, 'begin')
  assert.equal(auth.enabled(login), false)
  const key = Buffer.from(login.setup.key, 'hex')
  const code = () => totp(key, Math.floor(now / 30000))
  assert.throws(() => auth.security(login, 'enable', 'invalid'))
  auth.security(login, 'enable', code())
  assert.equal(auth.session(old), undefined)
  assert.throws(() => auth.claim(grant, 'Mac'))
  const file = dir + '/authenticators.json'
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!readFileSync(file, 'utf8').includes(recovery))
  auth = accounts(options)
  const step = await first()
  assert.equal(step.second, true)
  assert.equal(auth.session(step.request), undefined)
  assert.throws(() => auth.verify(step.request, code()))
  now += 30000
  const valid = auth.verify(step.request, code())
  assert.throws(() => auth.verify(step.request, code()))
  const mine = auth.session(valid)
  assert.throws(() => auth.security(mine, 'disable', code()))
  const failed = await first()
  for (let i = 0; i < 5; i++) assert.throws(() => auth.verify(failed.request, 'no'))
  now += 60000
  assert.throws(() => auth.verify(failed.request, code()))
  const expired = await first()
  now += 3600001
  assert.throws(() => auth.verify(expired.request, code()))
  const rescue = await first()
  const restored = auth.session(auth.verify(rescue.request, recovery))
  assert.ok(restored)
  assert.equal(auth.enabled(restored), false)
  assert.equal(auth.session(valid), undefined)
  assert.throws(() => auth.verify(rescue.request, recovery))
  now += 600001
  assert.throws(() => auth.security(restored, 'begin'), { message: 'recent' })
})
