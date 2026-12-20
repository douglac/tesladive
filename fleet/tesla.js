// SPDX-License-Identifier: GPL-3.0-only
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { reject } from '../accounts.js'

const redirect = 'https://tesladive.ai/app'
const auth = 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token'
export function tesla(env, http = fetch) {
  const { TESLA_CLIENT_ID: client_id, TESLA_CLIENT_SECRET: client_secret, TESLA_PROXY_CA } = env
  if (!client_id || !client_secret) throw Error('Missing Tesla OAuth configuration')
  const region = env.TESLA_REGION || 'na'
  if (!['na', 'eu'].includes(region)) throw Error('Invalid Tesla region')
  const audience = 'https://fleet-api.prd.' + region + '.vn.cloud.tesla.com'
  const ca = TESLA_PROXY_CA && readFileSync(TESLA_PROXY_CA)
  async function call(url, options) {
    const response = await http(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok)
      reject(
        502,
        response.status === 408 ? 'asleep' : response.status === 401 ? 'reconnect' : 'tesla'
      )
    return response.json()
  }
  const get = async (access, path) =>
    (
      await call(audience + '/api/1/vehicles' + path, {
        headers: { Authorization: 'Bearer ' + access },
      })
    ).response
  return {
    commands: !!ca,
    authorize(state) {
      return (
        'https://auth.tesla.com/oauth2/v3/authorize?' +
        new URLSearchParams({
          client_id,
          state,
          redirect_uri: redirect,
          response_type: 'code',
          scope: 'openid offline_access vehicle_device_data' + (ca ? ' vehicle_cmds' : ''),
        })
      )
    },
    async token({ code, refresh_token }) {
      const grant = code
        ? {
            grant_type: 'authorization_code',
            code,
            client_secret,
            audience,
            redirect_uri: redirect,
          }
        : { grant_type: 'refresh_token', refresh_token }
      const value = await call(auth, {
        method: 'POST',
        body: new URLSearchParams({ client_id, ...grant }),
      })
      if (!value.access_token || !value.refresh_token || !(value.expires_in > 0))
        reject(502, 'reconnect')
      return {
        access: value.access_token,
        refresh_token: value.refresh_token,
        expires: Date.now() + value.expires_in * 1000,
      }
    },
    async list(access) {
      const vehicles = []
      for (let page = 1; page <= 10; page++) {
        const entries = await get(access, '?page=' + page + '&per_page=100')
        if (!Array.isArray(entries)) reject(502, 'tesla')
        for (const v of entries)
          if (typeof v.vin === 'string' && /^[A-HJ-NPR-Z0-9]{17}$/.test(v.vin))
            vehicles.push({
              vin: v.vin,
              name: (v.display_name || 'Tesla').slice(0, 50) + ' · ' + v.vin.slice(-4),
            })
        if (entries.length < 100) break
      }
      return vehicles
    },
    async battery(access, vin) {
      const state = await get(access, '/' + vin + '/vehicle_data?endpoints=charge_state')
      const percent = state?.charge_state?.battery_level
      if (!Number.isFinite(percent)) reject(502, 'unavailable')
      return percent
    },
    // Only the local Tesla vehicle-command proxy holds the signing key.
    temperature(access, vin, degrees) {
      if (!ca) reject(403, 'disabled')
      return new Promise((resolve, fail) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            servername: 'localhost',
            port: 4443,
            ca,
            method: 'POST',
            path: '/api/1/vehicles/' + vin + '/command/set_temps',
            headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(9000),
          },
          (res) => {
            let data = ''
            res.on('data', (chunk) => {
              data += chunk
            })
            res.on('error', fail)
            res.on('end', () => {
              try {
                resolve(res.statusCode === 200 && JSON.parse(data).response?.result === true)
              } catch {
                resolve(false)
              }
            })
          }
        )
        req.on('error', fail)
        req.end(JSON.stringify({ driver_temp: degrees, passenger_temp: degrees }))
      })
    },
  }
}
