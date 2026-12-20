// SPDX-License-Identifier: GPL-3.0-only
import { reject } from '../accounts.js'
import { random } from '../store.js'
import { database } from './store.js'
import { tesla } from './tesla.js'

export function configure(env) {
  return fleet(database(env.DIVE_FLEET_KEY), tesla(env))
}

export function fleet(store, api, clock = Date.now) {
  const states = new WeakMap()
  const pending = new WeakMap()
  const browserId = (id) =>
    typeof id === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
  async function access(a) {
    if (!a.token) reject(403, 'reconnect')
    if (a.token.expires < clock() + 60000) a.token = await api.token(a.token)
    return a.token.access
  }
  // Commit rotated refresh tokens even if a subsequent vehicle request fails.
  async function use(owner, run) {
    const result = await store(owner, async (a) => {
      try {
        return { data: await run(a) }
      } catch (error) {
        return { error }
      }
    })
    if (result.error) throw result.error
    return result.data
  }
  async function account(login, data, lookup) {
    const { action, browser } = data
    if (action === 'pending' || action === 'answer') {
      const viewer = lookup(login, data.channel)
      if (!viewer) reject(403, 'session')
      const job = pending.get(viewer)
      if (!job || job.expires <= clock()) return {}
      if (action === 'pending') return { id: job.id, vehicle: job.vehicle, degrees: job.degrees }
      if (data.id !== job.id) reject(403, 'expired')
      pending.delete(viewer)
      job.finish(data.allow === true)
      return { ok: true }
    }
    if (!browserId(browser)) reject(400, 'browser')
    if (action === 'authorize') {
      const state = random()
      states.set(login, { state, browser, until: clock() + 600000 })
      return { url: api.authorize(state) }
    }
    return use(login.owner, async (a) => {
      if (action === 'callback') {
        const expected = states.get(login)
        if (
          !expected ||
          expected.state !== data.state ||
          expected.browser !== browser ||
          expected.until <= clock() ||
          typeof data.code !== 'string' ||
          !data.code
        )
          reject(403, 'expired')
        states.delete(login)
        a.token = await api.token({ code: data.code })
        a.browsers = {}
        a.vehicles = []
      }
      if (action === 'disconnect') {
        states.delete(login)
        a.deleted = true
        return { connected: false }
      }
      if (action === 'forget') delete a.browsers[browser]
      if (['callback', 'refresh', 'select'].includes(action)) {
        const vehicles = await api.list(await access(a))
        a.vehicles = vehicles.map((v) => ({
          ...v,
          id: a.vehicles?.find((old) => old.vin === v.vin)?.id || random(),
        }))
        if (action === 'select') {
          if (!a.vehicles.some((v) => v.id === data.id)) reject(403, 'vehicle')
          if (!a.browsers[browser] && Object.keys(a.browsers).length >= 64) reject(409, 'limit')
          a.browsers[browser] = { id: data.id, revision: random() }
        }
      } else if (!['status', 'forget'].includes(action)) reject(400, 'action')
      return {
        connected: !!a.token,
        commands: api.commands,
        vehicles: (a.vehicles || []).map(({ id, name }) => ({ id, name })),
        selected: a.browsers[browser]?.id,
      }
    })
  }
  async function tool(device, data, current) {
    const viewer = current(device)
    if (!viewer || !browserId(viewer.browser)) reject(403, 'session')
    if (!['battery', 'temperature'].includes(data.action)) reject(400, 'action')
    const degrees = data.degrees
    if (
      data.action === 'temperature' &&
      (!api.commands || !Number.isInteger(degrees) || degrees < 18 || degrees > 26)
    )
      reject(400, 'temperature')
    const check = () => {
      if (current(device) !== viewer) reject(403, 'session')
    }
    const resolve = async (a, revision) => {
      const binding = a.browsers[viewer.browser]
      if (!binding || (revision && binding.revision !== revision)) reject(403, 'vehicle')
      const v = a.vehicles.find((v) => v.id === binding.id)
      if (!v) reject(403, 'vehicle')
      const token = await access(a)
      const car = (await api.list(token)).find((x) => x.vin === v.vin)
      if (!car) reject(403, 'vehicle')
      check()
      return { ...car, revision: binding.revision, token }
    }
    const result = await use(device.owner, async (a) => {
      const car = await resolve(a)
      if (data.action === 'battery') {
        const percent = await api.battery(car.token, car.vin)
        check()
        return { vehicle: car.name, batteryPercent: percent }
      }
      return { vehicle: car.name, revision: car.revision }
    })
    if (data.action === 'battery') return result
    check()
    if (pending.has(viewer)) reject(409, 'pending')
    const allowed = await new Promise((finish) => {
      const timer = setTimeout(() => {
        pending.delete(viewer)
        finish(false)
      }, 30000)
      pending.set(viewer, {
        ...result,
        degrees,
        id: random(),
        expires: clock() + 30000,
        finish: (yes) => {
          clearTimeout(timer)
          finish(yes)
        },
      })
    })
    if (!allowed) reject(403, 'cancelled')
    return use(device.owner, async (a) => {
      const car = await resolve(a, result.revision)
      if (!(await api.temperature(car.token, car.vin, degrees))) reject(502, 'unconfirmed')
      return { vehicle: car.name, temperatureC: degrees, accepted: true }
    })
  }
  return { account, tool }
}
