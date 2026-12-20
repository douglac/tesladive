// SPDX-License-Identifier: GPL-3.0-only
import { createServer } from 'node:http'
import { request } from 'node:https'
import { createHash, randomBytes, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import catalog from './catalog.json' with { type: 'json' }

const origin = 'https://fleet.tesladive.ai'
const callback = origin + '/callback'
const regions = new Map(
  ['na', 'eu'].map((r) => [r, 'https://fleet-api.prd.' + r + '.vn.cloud.tesla.com'])
)
const tokenURL = 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token'
const scopes =
  'openid offline_access vehicle_device_data vehicle_location vehicle_cmds vehicle_charging_cmds'
const random = () => randomBytes(32).toString('base64url')
const digest = (input) => createHash('sha256').update(input).digest('base64url')
const valid = (s) => typeof s === 'string' && /^[\w-]{43}$/.test(s)
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status })
}

async function readBytes(stream, max) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    if ((size += chunk.length) > max) fail(413, 'Request too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJSON(stream, max = 32768) {
  const bytes = await readBytes(stream, max)
  try {
    const obj = JSON.parse(bytes)
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj
  } catch {}
  fail(400, 'Invalid JSON')
}

export function transport(ca) {
  return (url, { method = 'GET', token, form, body, proxy = false, pdf = false } = {}) =>
    new Promise((resolve, reject) => {
      const data = form
        ? new URLSearchParams(form).toString()
        : body
          ? JSON.stringify(body)
          : undefined
      const req = request(
        url,
        {
          method,
          ca: proxy ? ca : undefined,
          signal: AbortSignal.timeout(30000),
          headers: {
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
            ...(data
              ? {
                  'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
                  'Content-Length': Buffer.byteLength(data),
                }
              : {}),
          },
        },
        async (res) => {
          try {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              res.resume()
              const errors = {
                401: 'Reconnect your Tesla account',
                403: 'Check Tesla permissions and virtual key',
                408: 'Vehicle unavailable. Wake it and try again.',
                429: 'Tesla rate limit reached',
              }
              fail(
                errors[res.statusCode] ? res.statusCode : 502,
                errors[res.statusCode] ||
                  'Tesla rejected the request. Check vehicle support and parameters.'
              )
            }
            if (pdf) {
              const data = await readBytes(res, 8 * 1024 * 1024)
              if (!data.subarray(0, 5).equals(Buffer.from('%PDF-'))) fail(502, 'Invalid invoice')
              return resolve({ pdf: data.toString('base64') })
            }
            resolve(await readJSON(res, 8 * 1024 * 1024))
          } catch (e) {
            reject(e)
          }
        }
      )
      req.on('error', reject)
      req.end(data)
    })
}

export function createFleetService({ clientId, clientSecret, publicKey, send, now = Date.now }) {
  const states = new Map(),
    tickets = new Map(),
    sessions = new Map()
  const sweep = () => {
    for (const m of [states, tickets, sessions])
      for (const [k, v] of m) if (v.until <= now()) m.delete(k)
  }
  const timer = setInterval(sweep, 60000).unref()
  function save(m, k, obj, ttl) {
    if (m.size >= 2000) fail(503, 'Service busy')
    m.set(k, { ...obj, until: now() + ttl })
  }
  function take(m, k) {
    const value = m.get(k)
    if (!value || value.until <= now()) fail(401, 'Session expired. Connect again.')
    if (m !== sessions) m.delete(k)
    return value
  }
  async function grant(form) {
    const data = await send(tokenURL, { method: 'POST', form: { client_id: clientId, ...form } })
    if (!data.access_token || !data.refresh_token || !(data.expires_in > 0))
      fail(401, 'Tesla authorization failed')
    return {
      token: data.access_token,
      refresh: data.refresh_token,
      expires: now() + data.expires_in * 1000,
    }
  }
  async function api(s, { action, vin, params = {} }) {
    if (s.expires <= now() + 60000) {
      try {
        Object.assign(s, await grant({ grant_type: 'refresh_token', refresh_token: s.refresh }))
      } catch {
        fail(401, 'Reconnect your Tesla account')
      }
    }
    const call = (path, body, proxy = false) =>
      send((proxy ? 'https://localhost:4443' : s.base) + '/api/1/vehicles' + path, {
        method: body ? 'POST' : 'GET',
        token: s.token,
        body,
        proxy,
      })
    if (action === 'list') {
      const list = []
      for (let page = 1; page <= 100; page++) {
        const { response, pagination } = await call('?page=' + page + '&per_page=100')
        if (!Array.isArray(response)) fail(502, 'Invalid Tesla vehicle list')
        list.push(
          ...response.filter(
            (v) => typeof v.vin === 'string' && /^[A-HJ-NPR-Z0-9]{17}$/.test(v.vin)
          )
        )
        if (!(pagination?.num_pages > page)) break
      }
      s.vins = new Map(list.map((v) => [v.vin, v.granular_access?.hide_private !== true]))
      return {
        response: list.map(({ vin, display_name, state }) => ({ vin, display_name, state })),
      }
    }
    if (!s.vins?.has(vin)) fail(403, 'Please refresh your vehicles')
    const path = '/' + vin
    if (action === 'fleet_status') return call('/fleet_status', { vins: [vin] })
    if (action === 'wake_up') return call(path + '/wake_up', {})
    if (action === 'location' && !s.vins.get(vin)) fail(403, 'Location is private')
    const endpoints = 'charge_state;climate_state;vehicle_state;vehicle_config'
    if (action === 'location' || action === 'live')
      return call(
        path +
          '/vehicle_data?endpoints=' +
          (action === 'location' ? 'drive_state;location_data' : endpoints)
      )
    if (action === 'cached') return call(path + '/vehicle_data_cached')
    const item = catalog.find((c) => c.id === action)
    if (!item) fail(400, 'Unknown operation')
    const body = payload(item, params, now())
    const identifier = (value) => {
      if (!/^[A-Za-z0-9_-]{1,160}$/.test(value)) fail(400, 'Invalid identifier')
      return value
    }
    const page = body.page ?? 1
    const charging = s.base + '/api/1/dx/charging/'
    switch (action) {
      case 'vehicle':
        return call(path)
      case 'visit':
        return call(path + '/service_history/' + identifier(body.service_visit_id))
      case 'invitations':
        return call(path + '/invitations?page=' + page + '&per_page=25')
      case 'create_invite':
        return call(path + '/invitations', {})
      case 'revoke_invite':
        return call(path + '/invitations/' + identifier(body.invitation_id) + '/revoke', {})
      case 'remove_driver':
        return send(
          s.base +
            '/api/1/vehicles' +
            path +
            '/drivers?share_user_id=' +
            identifier(body.share_user_id),
          { method: 'DELETE', token: s.token }
        )
      case 'charging_history':
        return send(charging + 'history?vin=' + vin + '&pageNo=' + page + '&pageSize=25', {
          token: s.token,
        })
      case 'charging_sessions':
        return send(charging + 'sessions?vin=' + vin + '&limit=25&offset=' + (page - 1) * 25, {
          token: s.token,
        })
      case 'charging_invoice':
        return send(charging + 'invoice/' + identifier(body.content_id), {
          token: s.token,
          pdf: true,
        })
    }
    if (item.group === 'Reports') return call(path + '/' + action)
    if (item.group === 'Drivers') fail(400, 'Unknown driver operation')
    const result = await call(path + '/command/' + action, body, true)
    if (result.response?.result !== true)
      fail(422, 'Command not confirmed by Tesla. Check vehicle status before retrying.')
    return { response: { result: true } }
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Type', 'application/json')
    const json = (data) => res.end(JSON.stringify(data))
    const redirect = (url) => {
      res.writeHead(302, { Location: String(url) })
      res.end()
    }
    try {
      const { pathname, searchParams: q } = new URL(req.url, origin)
      const route = req.method + ' ' + pathname
      if (route === 'GET /.well-known/appspecific/com.tesla.3p.public-key.pem') {
        res.setHeader('Content-Type', 'application/x-pem-file')
        return res.end(publicKey)
      }
      if (route === 'GET /ready') return json({ service: 'my-cars', version: 1 })
      if (route === 'GET /connect') {
        const challenge = q.get('challenge'),
          base = regions.get(q.get('region'))
        if (!valid(challenge) || !base) fail(400, 'Invalid sign-in request')
        const state = random(),
          browser = random()
        save(states, state, { challenge, base, browser }, 600000)
        res.setHeader(
          'Set-Cookie',
          '__Host-fleet=' + browser + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600'
        )
        const url = new URL('https://auth.tesla.com/oauth2/v3/authorize')
        url.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: callback,
          response_type: 'code',
          state,
          scope: scopes,
          prompt_missing_scopes: 'true',
        })
        return redirect(url)
      }
      if (route === 'GET /callback') {
        const { browser, challenge, base } = take(states, q.get('state'))
        if (!req.headers.cookie?.split(/; */).includes('__Host-fleet=' + browser) || !q.get('code'))
          fail(403, 'Sign-in cancelled or expired')
        const auth = await grant({
          grant_type: 'authorization_code',
          code: q.get('code'),
          client_secret: clientSecret,
          audience: base,
          redirect_uri: callback,
        })
        const ticket = random()
        save(tickets, ticket, { challenge, base, ...auth }, 60000)
        return redirect('tesladive-fleet://oauth/complete?ticket=' + ticket)
      }
      if (
        req.method !== 'POST' ||
        req.headers['content-type']?.split(';')[0] !== 'application/json'
      )
        fail(404, 'Unknown route')
      const input = await readJSON(req)
      if (pathname === '/session') {
        const { challenge, ...session } = take(tickets, input.ticket)
        if (!valid(input.verifier) || digest(input.verifier) !== challenge)
          fail(403, 'Invalid sign-in')
        const key = random()
        save(sessions, digest(key), session, 30 * 86400000)
        return json({ key })
      }
      const key = digest(req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1] || '')
      if (pathname === '/disconnect') {
        sessions.delete(key)
        return json({})
      }
      if (pathname !== '/api') fail(404, 'Unknown route')
      const s = take(sessions, key)
      if (s.busy) fail(409, 'Another request is running')
      s.busy = true
      try {
        return json(await api(s, input))
      } catch (error) {
        if (error.status === 401) sessions.delete(key)
        throw error
      } finally {
        s.busy = false
      }
    } catch (e) {
      res.statusCode = e.status || 502
      json({
        error: e.status
          ? e.message
          : 'Fleet service unavailable. Check vehicle status before retrying.',
      })
    }
  })
  server.on('close', () => clearInterval(timer))
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    TESLA_CLIENT_ID: clientId,
    TESLA_CLIENT_SECRET: clientSecret,
    TESLA_PUBLIC_KEY,
    TESLA_PROXY_CA,
  } = process.env
  const pem = readFileSync(TESLA_PUBLIC_KEY, 'utf8')
  if (!clientId || !clientSecret || !pem.startsWith('-----BEGIN PUBLIC KEY-----'))
    throw Error('Invalid Tesla configuration')
  const key = createPublicKey(pem)
  if (key.asymmetricKeyDetails.namedCurve !== 'prime256v1')
    throw Error('Expected a Tesla P-256 public key')
  const publicKey = key.export({ format: 'pem', type: 'spki' })
  createFleetService({
    clientId,
    clientSecret,
    publicKey,
    send: transport(readFileSync(TESLA_PROXY_CA)),
  }).listen(4791, '127.0.0.1')
}

export function payload(item, params, time) {
  if (
    !params ||
    typeof params !== 'object' ||
    Array.isArray(params) ||
    Object.keys(params).some((k) => !item.fields.some((f) => f.name === k))
  )
    fail(400, 'Invalid parameters')
  const result = {}
  for (const { name, type, min, max, choices, optional } of item.fields) {
    const value = params[name]
    if (value === undefined && optional) continue
    const ok =
      type === 'bool'
        ? typeof value === 'boolean'
        : type === 'decimal' || type === 'int'
          ? Number.isFinite(value) &&
            value >= min &&
            value <= max &&
            (type !== 'int' || Number.isSafeInteger(value))
          : typeof value === 'string' &&
            value.trim() &&
            value.length <= 16384 &&
            (!choices || choices.includes(value)) &&
            (type !== 'pin' || /^\d{4}$/.test(value))
    if (!ok) fail(400, 'Invalid field: ' + name)
    result[name] = value
  }
  if (item.id === 'navigation_request')
    return {
      type: 'share_ext_content_raw',
      value: {
        'android.intent.ACTION': 'android.intent.action.SEND',
        'android.intent.TYPE': 'text/plain',
        'android.intent.TEXT': result.address,
        'android.intent.extra.TEXT': result.address,
      },
      locale: 'en-US',
      timestamp_ms: String(time),
    }
  return result
}
