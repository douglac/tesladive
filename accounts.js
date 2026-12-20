// SPDX-License-Identifier: GPL-3.0-only
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { enrollmentKey, matchCounter } from './authenticator.js'
import { record, random } from './store.js'
import { linkKeys, linkLifetime } from './link-key.js'

const minute = 60000
const hour = 60 * minute
export const loginDuration = 12 * hour
const digest = (value) => createHash('sha256').update(value).digest('hex')
export const validToken = (value) => typeof value === 'string' && /^[\w-]{43}$/.test(value)
export const normalize = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
export const validEmail = (email) =>
  email.length <= 254 &&
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)
export class Failure extends Error {
  constructor(status, reason) {
    super(reason)
    this.status = status
  }
}
export const reject = (status, reason) => {
  throw new Failure(status, reason)
}
const denied = () => reject(401, 'login')
const invalid = () => reject(400, 'code')
const limited = () => reject(429, 'limit')

export function accounts({
  revocations,
  dir,
  linkKey,
  issuer = 'local',
  clock = Date.now,
  send,
  emails,
  onExpire = () => {},
  onRemove = () => {},
} = {}) {
  const factors = record(dir, 'authenticators.json', [])
  const factorFor = (email) => factors.get().find((f) => f.owner === digest(email))
  const keys = linkKeys(linkKey, issuer)
  const devices = new Map()
  const revoked = new Map(revocations?.entries)
  // Keep only the counters needed for the current windows. Identifiers are
  // scoped to this process, and only timestamps are needed beyond an hour.
  let deliveries = []
  const challenges = new Map(),
    sessions = new Map(),
    grants = new Map()
  const macKey = random()
  const bucket = (type, value) =>
    createHmac('sha256', macKey)
      .update(type + ':' + value)
      .digest('hex')
  const proof = (id, code) =>
    createHmac('sha256', macKey)
      .update(id + ':' + code)
      .digest()
  const permitted = emails && new Set(emails.map(normalize))
  const permittedOwners = permitted && new Set([...permitted].map(keys.subject))
  const allowed = (email) => !permitted || permitted.has(email)
  function drop(key) {
    const login = sessions.get(key)
    if (!login) return
    sessions.delete(key)
    for (const [id, g] of grants) if (g.login === login) grants.delete(id)
    onExpire(login)
  }
  function clean() {
    const now = clock()
    deliveries = deliveries.filter((d) => d.at > now - 24 * hour)
    for (const d of deliveries) {
      if (d.at <= now - hour) {
        delete d.recipient
        delete d.ip
        delete d.used
      }
    }
    for (const [key, login] of sessions) if (login.until <= now) drop(key)
    for (const [id, until] of revoked) if (until <= now) revoked.delete(id)
    for (const [id, device] of devices) {
      if (device.until <= now) {
        devices.delete(id)
        onRemove(id)
      }
    }
    for (const login of sessions.values()) if (login.setup?.until <= now) delete login.setup
    for (const map of [challenges, grants])
      for (const [key, item] of map) if (item.until <= now) map.delete(key)
  }
  async function request(address, ip) {
    const email = normalize(address)
    if (!validEmail(email)) reject(400, 'email')
    if (!send) reject(503, 'mail')
    clean()
    const now = clock()
    const id = random()
    if (!allowed(email)) return id
    const recipient = bucket('recipient', email)
    const network = bucket('network', ip)
    const same = deliveries.filter((d) => d.recipient === recipient)
    if (
      same.some((d) => !d.used && d.at > now - minute) ||
      same.length >= 5 ||
      deliveries.length >= 40 ||
      deliveries.filter((d) => d.ip === network).length >= 10
    )
      limited()
    // Reserve quota before awaiting delivery so concurrent requests and provider failures count.
    const delivery = { recipient, ip: network, at: now }
    deliveries.push(delivery)
    const code = String(randomInt(1000000)).padStart(6, '0')
    try {
      await send(email, code)
    } catch {
      reject(503, 'delivery')
    }
    for (const [key, v] of challenges) if (v.email === email) challenges.delete(key)
    challenges.set(id, {
      email,
      delivery,
      proof: proof(id, code),
      until: clock() + 5 * minute,
      tries: 0,
    })
    return id
  }
  function verify(id, code) {
    const challenge = challenges.get(id)
    if (!challenge || clock() >= challenge.until) invalid()
    if (++challenge.tries >= 5) challenges.delete(id)
    if (challenge.second) {
      const token = second(challenge, code)
      challenges.delete(id)
      return token
    }
    if (
      typeof code !== 'string' ||
      !/^\d{6}$/.test(code) ||
      !timingSafeEqual(challenge.proof, proof(id, code))
    )
      invalid()
    challenges.delete(id)
    const factor = factorFor(challenge.email)
    if (factor) {
      const request = random()
      challenges.set(request, {
        email: challenge.email,
        delivery: challenge.delivery,
        second: true,
        until: clock() + 5 * minute,
        tries: 0,
      })
      return { second: true, request }
    }
    return issue(challenge)
  }
  function issue(challenge) {
    challenge.delivery.used = true
    const token = random(),
      key = digest(token)
    sessions.set(key, {
      key,
      email: challenge.email,
      owner: keys.subject(challenge.email),
      issued: clock(),
      until: clock() + loginDuration,
    })
    return token
  }
  function resetSecurity(email, keep, replacement) {
    const remaining = factors.get().filter((f) => f.owner !== digest(email))
    factors.set(replacement ? [...remaining, replacement] : remaining)
    for (const [id, c] of challenges) if (c.email === email) challenges.delete(id)
    for (const [id, g] of grants) if (g.login.email === email) grants.delete(id)
    for (const [id, l] of sessions) if (l.email === email && l !== keep) drop(id)
    if (keep) delete keep.setup
  }
  function second(challenge, code) {
    const factor = factorFor(challenge.email)
    if (!factor) invalid()
    if (
      typeof code === 'string' &&
      /^\d{16}$/.test(code) &&
      timingSafeEqual(Buffer.from(digest(code)), Buffer.from(factor.recovery))
    ) {
      resetSecurity(challenge.email, null, null)
    } else {
      const last = matchCounter(factor, code, clock())
      if (last === undefined) invalid()
      factors.set(factors.get().map((f) => (f === factor ? { ...f, last } : f)))
    }
    return issue(challenge)
  }
  function security(login, action, code) {
    if (sessions.get(login.key) !== login || login.until <= clock()) denied()
    const now = clock()
    const factor = factorFor(login.email)
    if (action === 'disable' && factor) {
      if (matchCounter(factor, code, now) === undefined) invalid()
      resetSecurity(login.email, login, null)
      return { ok: true }
    }
    if (factor) reject(409, 'enabled')
    if (action === 'begin') {
      if (now - login.issued > 10 * minute) reject(403, 'recent')
      const { key, secret } = enrollmentKey()
      const recovery = Array.from({ length: 4 }, () =>
        String(randomInt(10000)).padStart(4, '0')
      ).join('')
      login.setup = { key, recovery: digest(recovery), until: now + 5 * minute }
      return { secret, recovery }
    }
    const setup = login.setup
    if (action !== 'enable' || !setup || setup.until <= now) reject(400, 'setup')
    const last = matchCounter(setup, code, now)
    if (last === undefined) invalid()
    resetSecurity(login.email, login, {
      owner: digest(login.email),
      key: setup.key,
      recovery: setup.recovery,
      last,
    })
    return { ok: true }
  }
  function session(token) {
    if (!validToken(token)) return
    const key = digest(token)
    const login = sessions.get(key)
    if (login && login.until <= clock()) drop(key)
    return sessions.get(key)
  }
  function requireLogin(token) {
    const login = session(token)
    if (!login) denied()
    return login
  }
  function enroll(login) {
    if (sessions.get(login.key) !== login || login.until <= clock()) denied()
    for (const [key, g] of grants) if (g.login === login) grants.delete(key)
    const token = random()
    grants.set(digest(token), { login, until: clock() + minute })
    return token
  }
  function claim(token, label) {
    if (!validToken(token)) denied()
    const key = digest(token)
    const g = grants.get(key)
    if (!g || g.until <= clock() || g.login.until <= clock()) denied()
    grants.delete(key)
    const name = typeof label === 'string' ? label.trim() : ''
    if (!name || name.length > 60 || /[\p{Cc}\p{Cf}]/u.test(name)) reject(400, 'name')
    const owner = g.login.owner
    const mine = list(g.login)
    if (mine.length >= 12) reject(409, 'full')
    if (mine.some((d) => normalize(d.name) === normalize(name))) reject(409, 'duplicate')
    const id = random()
    const entry = { id, owner, name, until: clock() + linkLifetime }
    devices.set(id, entry)
    return { id, secret: keys.seal(entry) }
  }
  function device(secret) {
    const entry = keys.open(secret)
    if (!entry || entry.until <= clock() || revoked.has(entry.id)) return
    if (permittedOwners && !permittedOwners.has(entry.owner)) return
    const known = devices.get(entry.id)
    if (known) return known.owner === entry.owner ? known : undefined
    if (list(entry).length >= 12) return
    entry.name = 'Mac ' + entry.id.slice(0, 5)
    devices.set(entry.id, entry)
    return entry
  }
  function renew(entry) {
    const now = clock()
    if (
      devices.get(entry.id) !== entry ||
      now >= entry.until ||
      entry.until - now > linkLifetime / 2
    )
      return
    entry.until = now + linkLifetime
    return keys.seal(entry)
  }
  function rename(entry, name) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 60 ||
      /[\p{Cc}\p{Cf}]/u.test(name)
    )
      return
    if (list(entry).some((d) => d.id !== entry.id && normalize(d.name) === normalize(name))) return
    entry.name = name.trim()
  }
  function list(login) {
    return [...devices.values()]
      .filter((d) => d.owner === login.owner)
      .map(({ id, name }) => ({ id, name }))
  }
  function owned(login, id) {
    const entry = devices.get(id)
    if (entry && entry.owner === login.owner && entry.until > clock()) return entry
  }
  function remove(login, id) {
    const entry = owned(login, id)
    if (!entry) reject(404, 'device')
    function finish() {
      revoked.set(id, until)
      devices.delete(id)
      onRemove(id)
    }
    // An earlier renewed credential may outlive the one presented on reconnect.
    const until = clock() + linkLifetime
    if (revocations) return revocations.save(id, until).then(finish)
    finish()
  }
  return {
    request,
    verify,
    security,
    enabled: (login) => !!factorFor(login.email),
    session,
    requireLogin,
    enroll,
    claim,
    device,
    renew,
    rename,
    owned,
    remove,
    clean,
    list,
    logout(login, all = false) {
      if (!all) return drop(login.key)
      for (const [key, l] of sessions) if (l.email === login.email) drop(key)
    },
  }
}
