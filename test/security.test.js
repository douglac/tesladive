// SPDX-License-Identifier: GPL-3.0-only
import { testDirectory } from './temp.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { random } from '../store.js'
import { linkLifetime } from '../link-key.js'
import { once } from 'node:events'
import http from 'node:http'
import { WebSocket } from 'ws'
import { accounts, loginDuration } from '../accounts.js'
import { resend } from '../resend.js'
import { setup, owner } from './support.js'
import { identity, establish } from '../web/secure.js'

test('bidirectional encryption, tamper detection, message order, replay and session isolation', async () => {
  const a = await identity(),
    b = await identity()
  const mac = await establish(a, b.bytes, true, 'test')
  const car = await establish(b, a.bytes, false, 'test')
  const data = new Uint8Array([1, 2, 3])
  const first = await mac.seal(data),
    second = await mac.seal(data)
  const tampered = first.slice()
  tampered[12] ^= 1
  await assert.rejects(car.open(tampered))
  await assert.rejects(car.open(second))
  await assert.rejects(mac.open(first))
  await assert.rejects(car.openSignal(first))
  const signal = await mac.sealSignal(data)
  await assert.rejects(car.open(signal))
  assert.deepEqual(await car.openSignal(signal), data)
  await assert.rejects(car.openSignal(signal))
  const other = await establish(b, a.bytes, false, 'outra')
  await assert.rejects(other.open(first))
  assert.deepEqual(await car.open(first), data)
  await assert.rejects(car.open(first))
  assert.deepEqual(await car.open(second), data)
  assert.deepEqual(await mac.open(await car.seal(data)), data)
  assert.deepEqual(await mac.openSignal(await car.sealSignal(data)), data)
})

test('one-time codes expire, allow five attempts and enforce replacement and resend limits', async () => {
  let now = 0,
    code
  const auth = accounts({
    clock: () => now,
    send: async (_, c) => {
      code = c
    },
  })
  const request = () => auth.request(owner, '127.0.0.1')
  let id = await request()
  assert.match(code, /^\d{6}$/)
  await assert.rejects(request(), { status: 429 })
  const bad = code === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) assert.throws(() => auth.verify(id, bad), { message: 'code' })
  assert.throws(() => auth.verify(id, code))
  now += 60000
  id = await request()
  now += 300000
  assert.throws(() => auth.verify(id, code))
  const old = await request(),
    oldCode = code
  now += 60000
  id = await request()
  assert.throws(() => auth.verify(old, oldCode))
  const token = auth.verify(id, code)
  assert.throws(() => auth.verify(id, code))
  assert.equal(auth.session(token).email, owner)
  now += loginDuration
  assert.equal(auth.session(token), undefined)
})

test('a returning Mac proves its link to a fresh hub without a stored user directory', async (t) => {
  const dir = testDirectory(t)
  let now = 0,
    code
  const options = {
    dir,
    linkKey: random(),
    clock: () => now,
    send: async (_, c) => {
      code = c
    },
  }
  const a = accounts(options)
  const login = async (auth, email) => auth.verify(await auth.request(email, '127.0.0.1'), code)
  const token = await login(a, owner.toUpperCase())
  const user = a.requireLogin(token)
  const expired = a.enroll(user)
  now += 60000
  assert.throws(() => a.claim(expired, 'Test'))
  const grant = a.enroll(user)
  const device = a.claim(grant, 'My Mac')
  assert.throws(() => a.claim(grant, 'Copy'))
  assert.deepEqual(readdirSync(dir), [])
  assert.deepEqual(Object.keys(device).sort(), ['id', 'secret'])
  assert.deepEqual(a.list(user), [{ id: device.id, name: 'My Mac' }])
  const other = a.requireLogin(await login(a, 'other@example.test'))
  assert.deepEqual(a.list(other), [])
  assert.throws(() => a.remove(other, device.id), { status: 404 })
  const b = accounts(options)
  assert.equal(b.session(token), undefined)
  const again = b.requireLogin(await login(b, owner))
  assert.deepEqual(b.list(again), [])
  assert.equal(b.device(device.secret).id, device.id)
  assert.deepEqual(b.list(again), [{ id: device.id, name: 'Mac ' + device.id.slice(0, 5) }])
  const pending = b.enroll(again)
  b.remove(again, device.id)
  b.logout(again)
  assert.throws(() => b.claim(pending, 'Mac'))
  assert.equal(b.device(device.secret), undefined)
  assert.deepEqual(readdirSync(dir), [])
})

test('link keys are scoped to an issuer, account policy, deployment and limited lifetime', async () => {
  let now = 0,
    code
  const options = {
    issuer: 'https://dive.example',
    linkKey: random(),
    clock: () => now,
    send: async (_, c) => {
      code = c
    },
  }
  const auth = accounts(options)
  const login = auth.requireLogin(auth.verify(await auth.request(owner, '127.0.0.1'), code))
  const { id, secret } = auth.claim(auth.enroll(login), 'Synthetic Mac')
  const device = auth.device(secret)
  assert.equal(device.id, id)
  assert.equal(auth.renew(device), undefined)
  const changed = secret.slice(0, 5) + (secret[5] === 'a' ? 'b' : 'a') + secret.slice(6)
  for (const token of [changed, '', null, secret.slice(1), secret + 'x', random()])
    assert.equal(auth.device(token), undefined)
  for (const change of [
    { linkKey: random() },
    { issuer: 'https://other.example' },
    { emails: ['other@example.test'] },
  ])
    assert.equal(accounts({ ...options, ...change }).device(secret), undefined)
  now += linkLifetime / 2
  const next = auth.renew(device)
  assert.ok(next && next !== secret)
  now += linkLifetime / 2
  assert.equal(auth.device(secret), undefined)
  assert.equal(auth.device(next).id, id)
  auth.remove(device, id)
  assert.equal(auth.device(next), undefined)
  assert.equal(auth.renew(device), undefined)
  now += linkLifetime
  auth.clean()
  assert.equal(accounts(options).device(next), undefined)
})

test('Resend uses the configured sender, enforces the allowlist and handles failures safely', async () => {
  let calls = 0
  const send = resend('fixture', 'dive@example.test', async (url, args) => {
    calls++
    assert.equal(url, 'https://api.resend.com/emails')
    assert.equal(args.method, 'POST')
    assert.equal(args.redirect, 'error')
    assert.ok(args.headers.Authorization === 'Bearer fixture')
    const mail = JSON.parse(args.body)
    assert.equal(mail.from, 'Tesla Dive <dive@example.test>')
    assert.deepEqual(mail.to, [owner])
    assert.equal(mail.subject, 'Your Tesla Dive sign-in code')
    assert.match(mail.html, /lang="en"/)
    for (const body of [mail.text, mail.html]) {
      assert.match(body, /expires in 5 minutes/)
      assert.match(body, /Keep this code private/)
    }
    assert.ok(/\d{6}/.test(mail.text) && /\d{6}/.test(mail.html))
    return Response.json({ id: 'ok' })
  })
  const auth = accounts({ send, emails: [owner] })
  await auth.request('other@example.test', 'test')
  assert.equal(calls, 0)
  await auth.request(owner, 'test')
  assert.equal(calls, 1)
  await assert.rejects(auth.request('a@example.com\nBcc: b@example.com', 'test'), { status: 400 })
  await assert.rejects(accounts().request(owner, 'test'), { status: 503 })
  const broken = resend(
    'fixture',
    'dive@example.test',
    async () => new Response('internal details', { status: 403 })
  )
  await assert.rejects(accounts({ send: broken }).request(owner, 'test'), {
    status: 503,
    message: 'delivery',
  })
})

test('the tunnel requires HTTPS, a session cookie, a matching origin and device ownership', async (t) => {
  const pub = 'https://dive.example'
  const { inbox, admin } = await setup(t, 14767, { publicOrigin: pub, tunnelPort: 14768 })
  const proxy = {
    Host: 'dive.example',
    'CF-Connecting-IP': '192.0.2.1',
    'X-Forwarded-Proto': 'https',
  }
  const request = (path, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const h = {
        ...proxy,
        Origin: pub,
        'X-Dive': 'account',
        'Content-Type': 'application/json',
        ...headers,
      }
      const req = http.request(
        'http://127.0.0.1:14768' + path,
        { method: body ? 'POST' : 'GET', headers: h },
        (res) => {
          let data = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => (data += chunk))
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }))
        }
      )
      req.on('error', reject)
      req.end(body && JSON.stringify(body))
    })
  const plain = { 'X-Forwarded-Proto': 'http' }
  const redirect = await request('/', null, plain)
  assert.equal(redirect.status, 308)
  assert.equal(redirect.headers.location, pub + '/')
  assert.equal((await request('/', null, { Host: 'outro.example' })).status, 404)
  assert.equal((await request('/')).headers['strict-transport-security'], 'max-age=31536000')
  assert.equal((await request('/')).status, 200)
  for (const path of [
    '/mac',
    '/link-computer',
    '/vincular',
    '/state',
    '/.env',
    '/.tunnel/tesla-dive.json',
    '/.access.json',
    '/.dive/deliveries.json',
    '/.dive/devices.json',
    '/.dive/computer.json',
    '/../server.js',
  ])
    assert.equal((await request(path)).status, 404)
  for (const path of ['/stop', '/renew', '/capture', '/attach', '/unlink', '/state', '/click'])
    assert.equal(
      (await request(path, {}, { Origin: 'http://127.0.0.1:14767', 'X-Dive': 'local' })).status,
      404
    )
  assert.equal((await request('/api/request', { email: owner }, plain)).status, 404)
  assert.equal(
    (await request('/api/request', { email: owner }, { Origin: 'https://outro.example' })).status,
    404
  )
  assert.equal((await request('/api/me', {})).status, 401)
  assert.equal((await request('/api/enroll', {})).status, 401)
  assert.equal((await request('/api/request', { email: 'x'.repeat(2100) })).status, 413)
  const issued = await request('/api/request', { email: owner })
  assert.equal(issued.status, 200)
  assert.deepEqual(Object.keys(JSON.parse(issued.data)), ['request'])
  const verify = await request('/api/verify', {
    request: JSON.parse(issued.data).request,
    code: inbox.get(owner),
  })
  assert.equal(verify.status, 200)
  const cookie = verify.headers['set-cookie'][0]
  assert.doesNotMatch(cookie, /Max-Age|Expires/i)
  assert.ok(
    cookie.startsWith('__Host-dive=') &&
      ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict'].every((v) => cookie.includes(v))
  )
  const Cookie = cookie.split(';')[0]
  assert.deepEqual(JSON.parse((await request('/api/me', {}, { Cookie })).data), {
    email: owner,
    devices: [],
  })
  const connect = (headers = {}, origin = pub, path = '/link') =>
    new WebSocket('ws://127.0.0.1:14768' + path, { origin, headers: { ...proxy, ...headers } })
  for (const ws of [
    connect(plain),
    connect({ Cookie }, 'https://outro.example'),
    connect({ Cookie }, pub, '/host'),
  ])
    await assert.rejects(once(ws, 'open'), { code: 'ECONNRESET' })
  await assert.rejects(once(connect(), 'open'), /401/)
  const ws = connect({ Cookie })
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 'a'.repeat(43) }))
  assert.equal((await once(ws, 'close'))[0], 4002)
  assert.equal((await admin('state')).status, 'offline')
  await request('/api/logout', {}, { Cookie })
  assert.equal((await request('/api/me', {}, { Cookie })).status, 401)
  await assert.rejects(once(connect({ Cookie }), 'open'), /401/)
})

test('account, IP and daily mail limits work in memory without leaving a delivery history', async (t) => {
  const dir = testDirectory(t)
  let now = 0,
    code,
    sent = 0
  const options = {
    dir,
    clock: () => now,
    send: async (_, c) => {
      code = c
      sent++
    },
  }
  const auth = accounts(options)
  async function enter(email, ip) {
    const request = await auth.request(email, ip)
    auth.verify(request, code)
  }
  for (let i = 0; i < 5; i++) await enter(owner, '192.0.2.1')
  await assert.rejects(auth.request(owner, '192.0.2.2'), { status: 429 })
  for (let i = 0; i < 5; i++) await enter('another@example.test', '192.0.2.1')
  await assert.rejects(auth.request('third@example.test', '192.0.2.1'), { status: 429 })
  now += 3600000
  for (let i = 0; i < 30; i++) await enter('account' + i + '@example.test', '192.0.2.' + (i + 1))
  await assert.rejects(auth.request(owner, '192.0.2.50'), { status: 429 })
  assert.equal(sent, 40)
  assert.deepEqual(readdirSync(dir), [])
  now = 86400000
  await enter(owner, '192.0.2.50')
  assert.equal(sent, 41)
  assert.deepEqual(readdirSync(dir), [])
})

test('concurrent requests and provider failures count toward the resend limit', async () => {
  let now = 0,
    calls = 0
  const auth = accounts({
    clock: () => now,
    send: async () => {
      if (++calls === 1) throw Error('Test failure')
    },
  })
  const request = () => auth.request(owner, '192.0.2.1')
  const pending = request()
  await assert.rejects(request(), { status: 429 })
  await assert.rejects(pending, { status: 503 })
  assert.equal(calls, 1)
  now += 60000
  await request()
  assert.equal(calls, 2)
})
