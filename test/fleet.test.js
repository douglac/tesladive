// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import catalog from '../fleet/catalog.json' with { type: 'json' }
import { createFleetService, payload } from '../fleet/service.js'

const vin = '5YJ00000000000001'
const second = '5YJ00000000000002'

async function fixture(t) {
  let time = 1000000
  const calls = []
  const server = createFleetService({
    clientId: 'demo',
    clientSecret: 'development',
    publicKey: 'public',
    now: () => time,
    send: async (url, opts) => {
      calls.push({ url, ...opts })
      if (opts.form)
        return { access_token: 'access' + time, refresh_token: 'refresh' + time, expires_in: 120 }
      if (url.includes('?page='))
        return {
          response: url.includes('?page=1&')
            ? [{ vin, display_name: 'One' }]
            : [{ vin: second, granular_access: { hide_private: true } }],
          pagination: { num_pages: 2 },
        }
      if (url.endsWith('door_unlock')) return { response: { result: false } }
      return { response: { result: true } }
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const get = (route, headers) => fetch(base + route, { redirect: 'manual', headers })
  const post = (route, body, key) =>
    fetch(base + route, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const start = await get('/connect?region=eu&challenge=' + challenge)
  const auth = new URL(start.headers.get('location'))
  assert.equal(auth.origin, 'https://auth.tesla.com')
  assert.ok(auth.searchParams.get('scope').includes('vehicle_location'))
  const cookie = start.headers.get('set-cookie').split(';')[0]
  const cb = '/callback?code=example&state=' + auth.searchParams.get('state')
  async function redeem() {
    const callback = await get(cb, { cookie })
    const redirect = new URL(callback.headers.get('location'))
    assert.equal(redirect.protocol, 'tesladive-fleet:')
    const ticket = redirect.searchParams.get('ticket')
    assert.equal(calls[0].form.audience, 'https://fleet-api.prd.eu.vn.cloud.tesla.com')
    return { ticket, verifier }
  }
  async function login() {
    const body = await redeem()
    const session = await (await post('/session', body)).json()
    assert.deepEqual(Object.keys(session), ['key'])
    assert.equal((await post('/session', body)).status, 401)
    const api = (action, params = {}, id = vin) =>
      post('/api', { action, params, vin: id }, session.key)
    const list = await (await api('list')).json()
    assert.deepEqual(
      list.response.map((v) => v.vin),
      [vin, second]
    )
    return { api, key: session.key }
  }
  return { get, post, cb, cookie, redeem, login, calls, advance: (n) => (time += n) }
}

test('Fleet sign-in binds the callback to its browser', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.get(f.cb)).status, 403)
  assert.equal(f.calls.length, 0)
  assert.equal((await f.get('/.well-known/appspecific/com.tesla.3p.public-key.pem')).status, 200)
})
test('Fleet callback and app ticket are single-use and bound to the Mac verifier', async (t) => {
  const f = await fixture(t)
  const body = await f.redeem()
  assert.equal((await f.get(f.cb, { cookie: f.cookie })).status, 401)
  assert.equal((await f.post('/session', { ...body, verifier: 'x'.repeat(43) })).status, 403)
  assert.equal((await f.post('/session', body)).status, 401)
})
test('Fleet tickets expire', async (t) => {
  const f = await fixture(t)
  const body = await f.redeem()
  f.advance(60000)
  assert.equal((await f.post('/session', body)).status, 401)
})
test('Fleet enforces VIN, privacy and parameter checks before contacting Tesla', async (t) => {
  const f = await fixture(t)
  const { api } = await f.login()
  const n = f.calls.length
  assert.equal((await api('door_lock', {}, '5YJ00000000000003')).status, 403)
  assert.equal((await api('location', {}, second)).status, 403)
  assert.equal((await api('../arbitrary')).status, 400)
  assert.equal((await api('set_charge_limit', { percent: 101 })).status, 400)
  assert.equal((await api('door_lock', { extra: 1 })).status, 400)
  assert.equal(f.calls.length, n)
  assert.equal((await api('cached', {}, second)).status, 200)
  assert.ok(f.calls.at(-1).url.endsWith(second + '/vehicle_data_cached'))
  await api('live')
  assert.ok(!f.calls.at(-1).url.includes('location_data'))
  await api('location')
  assert.ok(f.calls.at(-1).url.includes('location_data'))
})
test('Fleet rotates refresh tokens, routes commands to proxy, reports refusals and disconnects', async (t) => {
  const f = await fixture(t)
  const { api, key } = await f.login()
  f.advance(61000)
  assert.equal((await api('navigation_request', { address: 'Campo Grande' })).status, 200)
  assert.equal(f.calls.at(-2).form.refresh_token, 'refresh1000000')
  const cmd = f.calls.at(-1)
  assert.equal(
    cmd.url,
    'https://localhost:4443/api/1/vehicles/' + vin + '/command/navigation_request'
  )
  assert.equal(cmd.proxy, true)
  assert.equal(cmd.token, 'access1061000')
  assert.equal(cmd.body.value['android.intent.extra.TEXT'], 'Campo Grande')
  f.advance(61000)
  assert.equal((await api('door_unlock')).status, 422)
  assert.equal(f.calls.at(-2).form.refresh_token, 'refresh1061000')
  assert.equal((await f.post('/disconnect', {}, key)).status, 200)
  assert.equal((await api('list')).status, 401)
})
test('Fleet command catalog has unique, typed controls', () => {
  const items = catalog.filter((c) => !['Reports', 'Drivers'].includes(c.group))
  assert.equal(new Set(items.map((c) => c.id)).size, 72)
  for (const item of items) {
    const fields = {}
    for (const field of item.fields)
      fields[field.name] =
        field.choices?.[0] ??
        field.min ??
        { bool: true, pin: '1234', text: 'Example', secret: 'example' }[field.type]
    assert.doesNotThrow(() => payload(item, fields, 0), item.id)
    if (item.fields.some((f) => !f.optional)) assert.throws(() => payload(item, {}, 0))
  }
})

test('Driver and charging requests use fixed Fleet resources, separate from signed commands', async (t) => {
  const f = await fixture(t)
  const { api } = await f.login()
  assert.equal((await api('revoke_invite', { invitation_id: '../drivers' })).status, 400)
  await api('create_invite')
  assert.ok(f.calls.at(-1).url.endsWith(vin + '/invitations'))
  assert.equal(f.calls.at(-1).method, 'POST')
  await api('remove_driver', { share_user_id: '123' })
  assert.equal(f.calls.at(-1).method, 'DELETE')
  assert.ok(f.calls.at(-1).url.endsWith(vin + '/drivers?share_user_id=123'))
  await api('charging_history', { page: 2 })
  assert.ok(f.calls.at(-1).url.endsWith('history?vin=' + vin + '&pageNo=2&pageSize=25'))
  await api('charging_invoice', { content_id: 'abc-123' })
  assert.equal(f.calls.at(-1).pdf, true)
})

test('Fleet service identifies itself to the app and expires idle sessions', async (t) => {
  const f = await fixture(t)
  const ready = await f.get('/ready')
  assert.deepEqual(await ready.json(), { service: 'my-cars', version: 1 })
  assert.equal(ready.headers.get('cache-control'), 'no-store')
  const { api } = await f.login()
  const before = f.calls.length
  f.advance(30 * 86400000)
  assert.equal((await api('list')).status, 401)
  assert.equal(f.calls.length, before)
})
