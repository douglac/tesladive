// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { request } from 'node:http'
import { WebSocket } from 'ws'
import { testDirectory } from './temp.js'
import { appleSession } from '../screen-login.js'
import { createService } from '../server.js'
import { launchOptions } from '../config.js'

test('setup creates a private template once and refuses to replace it', (t) => {
  const cwd = testDirectory(t)
  const script = fileURLToPath(new URL('../scripts/init-config.js', import.meta.url))
  const init = () => execFileSync(process.execPath, [script], { cwd, stdio: 'pipe' })
  init()
  const file = cwd + '/.env'
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const template = readFileSync(file, 'utf8')
  assert.match(template, /^RESEND_API_KEY=$/m)
  assert.ok(/^DIVE_LINK_KEY=[\w-]{43}$/m.test(template))
  assert.throws(init)
  assert.equal(readFileSync(file, 'utf8'), template)
  assert.throws(() => launchOptions(['--quick'], {}, file), /RESEND_API_KEY/)
  for (const name of [
    'http://dive.example',
    'https://dive.example/',
    'https://dive.example/app',
    'https://a@dive.example',
    'https://dive.example?x=1',
  ]) {
    assert.throws(() => launchOptions(['--connect'], { DIVE_SERVER_URL: name }, file), /HTTPS/)
  }
})

test('a standalone hub serves accounts and remote agents, never local Mac actions', async (t) => {
  const dir = testDirectory(t)
  const publicOrigin = 'https://dive.example'
  let otp
  const service = createService({
    dir,
    serverOnly: true,
    directOnly: true,
    publicOrigin,
    linkPort: 4765,
    send: async (_, value) => {
      otp = value
    },
  })
  assert.ok(!service.tunnel)
  service.listen(0, '127.0.0.1')
  t.after(() => service.close())
  await once(service, 'listening')
  const port = service.address().port
  const headers = {
    Host: 'dive.example',
    'X-Forwarded-Proto': 'https',
    'CF-Connecting-IP': '192.0.2.1',
  }
  const http = (path, body, extra = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method: body ? 'POST' : 'GET',
          headers: {
            ...headers,
            Origin: publicOrigin,
            'X-Dive': 'account',
            'Content-Type': 'application/json',
            ...extra,
          },
        },
        (res) => {
          let data = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            data += chunk
          })
          res.on('end', () => resolve({ status: res.statusCode, data, headers: res.headers }))
        }
      )
      req.on('error', reject)
      req.end(body && JSON.stringify(body))
    })
  const home = await http('/')
  assert.equal(home.status, 200)
  const license = await http('/LICENSE')
  assert.equal(license.status, 200)
  assert.equal(license.data, readFileSync('LICENSE', 'utf8'))
  assert.match(home.data, /data-local="http:\/\/127\.0\.0\.1:4765"/)
  assert.equal((await http('/novnc/core/rfb.js')).status, 200)
  assert.equal((await http('/novnc/LICENSE.txt')).status, 200)
  for (const path of [
    '/mac',
    '/host',
    '/link-computer',
    '/vincular',
    '/state',
    '/.env',
    '/.dive/devices.json',
    '/screen-login.js',
    '/novnc/package.json',
    '/novnc/../.env',
    '/node_modules/@novnc/novnc/core/rfb.js',
  ])
    assert.equal((await http(path)).status, 404)
  for (const path of ['/state', '/capture', '/attach', '/stop', '/unlink', '/click'])
    assert.equal((await http(path, {}, { 'X-Dive': 'local' })).status, 404)
  assert.equal((await http('/', null, { 'CF-Connecting-IP': 'invalid' })).status, 404)
  const challenge = await http('/api/request', { email: 'account@example.test' })
  const verification = await http('/api/verify', {
    request: JSON.parse(challenge.data).request,
    code: otp,
  })
  assert.equal(verification.status, 200)
  const Cookie = verification.headers['set-cookie'][0].split(';')[0]
  const grant = JSON.parse((await http('/api/enroll', {}, { Cookie })).data).grant
  const claimed = await http(
    '/agent/link',
    { grant, name: 'Mac' },
    { 'X-Dive': 'agent', Origin: '' }
  )
  assert.equal(claimed.status, 200)
  const { id, secret } = JSON.parse(claimed.data)
  const base = 'ws://127.0.0.1:' + port
  const agent = new WebSocket(base + '/agent', {
    headers: { ...headers, Authorization: 'Bearer ' + secret },
  })
  await once(agent, 'open')
  agent.send(JSON.stringify({ type: 'state', state: 'online' }))
  // Production does not admit legacy viewers or relayed lock-screen requests.
  for (const hello of [{ id }, { id, p2p: 1, unlock: true }, { id, p2p: 1, relay: true }]) {
    const denied = new WebSocket(base + '/link', {
      origin: publicOrigin,
      headers: { ...headers, Cookie },
    })
    await once(denied, 'open')
    denied.send(JSON.stringify(hello))
    assert.equal((await once(denied, 'close'))[0], 4017)
  }
  const car = new WebSocket(base + '/link', {
    origin: publicOrigin,
    headers: { ...headers, Cookie },
  })
  await once(car, 'open')
  const pending = once(agent, 'message', { signal: AbortSignal.timeout(3000) })
  car.send(JSON.stringify({ id, p2p: 1 }))
  assert.equal(JSON.parse((await pending)[0]).type, 'start')
  const closed = once(car, 'close')
  await http('/api/remove', { id }, { Cookie })
  assert.equal((await closed)[0], 4002)
  assert.deepEqual(readdirSync(dir), [])
})

test('switching servers never forwards or deletes an existing device credential', async (t) => {
  const dir = testDirectory(t)
  const { linkStore, random } = await import('../store.js')
  const { linkKeys } = await import('../link-key.js')
  const { computer } = await import('../computer.js')
  const first = 'https://first.example'
  const storage = linkStore(dir, first)
  const secret = linkKeys(random(), first).seal({ id: random(), owner: random(), until: 1000 })
  storage.set(secret)
  const second = 'https://second.example'
  const mac = computer({ dir, issuer: second, site: () => second })
  t.after(() => mac.close())
  mac.connect()
  const info = mac.info()
  assert.equal(info.linked, true)
  assert.equal(info.differentServer, true)
  assert.equal(info.connected, false)
  assert.ok(!('secret' in info))
  await assert.rejects(mac.link({ name: 'Duplicate', grant: random() }), { status: 409 })
  assert.ok(linkStore(dir, first).get() === secret)
  assert.deepEqual(readdirSync(dir), ['computer.key'])
  assert.equal(statSync(dir + '/computer.key').mode & 0o777, 0o600)
  assert.ok(!readFileSync(dir + '/computer.key', 'utf8').includes(first))
  await mac.unlink()
  assert.deepEqual(readdirSync(dir), [])
})

test('the login adapter requires Apple authentication, a shared session and bounded input', () => {
  const banner = Buffer.from('RFB 003.889\n')
  const version = Buffer.from('RFB 003.008\n')
  let writes = 0
  const link = () =>
    appleSession({
      write() {
        writes++
      },
      deliver() {},
      rejected() {
        assert.fail()
      },
    })
  const unsupported = link()
  unsupported.receive(banner)
  unsupported.send(version)
  assert.throws(() => unsupported.receive(Buffer.from([2, 1, 2])))
  const login = link()
  login.receive(banner.subarray(0, 2))
  login.receive(banner.subarray(2))
  login.send(version)
  login.receive(Buffer.from([2, 1, 30]))
  assert.throws(() => login.send(Buffer.of(1)))
  login.send(Buffer.of(30))
  login.receive(Buffer.concat([Buffer.from([0, 2, 0, 128]), Buffer.alloc(256)]))
  assert.throws(() => login.send(Buffer.of(1)))
  login.send(Buffer.alloc(256))
  assert.equal(login.shared, false)
  login.receive(Buffer.alloc(4))
  assert.equal(login.shared, false)
  assert.throws(() => login.send(Buffer.of(0)))
  login.send(Buffer.of(1))
  assert.equal(login.shared, true)
  const count = writes
  login.send(Buffer.of(6))
  assert.throws(() => login.send(Buffer.of(250, 0, 1, 1)))
  assert.throws(() => login.send(Buffer.of(4, 0, 0)))
  assert.equal(writes, count)
})
