// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { identity, establish } from './web/secure.js'
import { reject } from './accounts.js'

const derive = promisify(scrypt)
const hash = (value, salt) =>
  derive(value, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 ** 2 })
const valid = (value) =>
  typeof value === 'string' &&
  value.length <= 128 &&
  value.trim().length >= 12 &&
  value.isWellFormed()

function check(path, folder) {
  const stat = lstatSync(path)
  if (
    stat.uid !== process.getuid() ||
    stat.mode & 0o077 ||
    !(folder ? stat.isDirectory() : stat.isFile() && stat.nlink === 1 && stat.size <= 1024)
  )
    throw Error('Invalid private computer password storage.')
}

// Stored independently of the link so reconnecting or relinking cannot reset the limit.
export function computerPassword(dir, clock) {
  const file = dir && join(dir, 'access.key')
  let record,
    busy = false,
    editing = false
  if (file) {
    try {
      check(dir, true)
      check(file, false)
      record = JSON.parse(readFileSync(file, 'utf8'))
      if (
        typeof record?.salt !== 'string' ||
        typeof record.digest !== 'string' ||
        !/^[a-f0-9]{32}$/.test(record.salt) ||
        !/^[a-f0-9]{64}$/.test(record?.digest) ||
        !Array.isArray(record.attempts) ||
        record.attempts.length > 5 ||
        !record.attempts.every(Number.isSafeInteger)
      )
        throw Error('Invalid computer password record.')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  function save(next) {
    if (file) {
      mkdirSync(dir, { mode: 0o700, recursive: true })
      check(dir, true)
      if (!next) rmSync(file)
      else {
        const tmp = file + '.' + randomBytes(16).toString('hex')
        try {
          writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true })
          renameSync(tmp, file)
        } finally {
          rmSync(tmp, { force: true })
        }
      }
    }
    record = next
  }
  const recent = () => record.attempts.filter((time) => time > clock() - 300000)
  async function verify(value) {
    if (!valid(value)) return false
    return timingSafeEqual(await hash(value, record.salt), Buffer.from(record.digest, 'hex'))
  }
  return {
    get enabled() {
      return !!record
    },
    get blocked() {
      return busy || editing
    },
    get limited() {
      return recent().length >= 5
    },
    async settings({ action, current, password }, active) {
      if (active || busy) reject(409, 'busy')
      if (action === 'open') {
        editing = true
        return { enabled: !!record }
      }
      if (action === 'close') {
        editing = false
        return { ok: true }
      }
      if (!editing || !['save', 'remove'].includes(action)) reject(409, 'closed')
      if (action === 'save' && !valid(password)) reject(400, 'length')
      busy = true
      try {
        if (record && !(await verify(current))) reject(403, 'current')
        if (action === 'remove') {
          if (!record) reject(409, 'missing')
          save(undefined)
        } else {
          const salt = randomBytes(16).toString('hex')
          save({ salt, digest: (await hash(password, salt)).toString('hex'), attempts: [] })
        }
        return { enabled: !!record }
      } finally {
        busy = false
      }
    },
    async challenge(entry) {
      entry.pair = await identity()
      return Buffer.from(entry.pair.bytes).toString('base64')
    },
    async answer(entry, packet) {
      if (busy || editing || !record || !entry.pair || recent().length >= 5) return false
      busy = true
      const pair = entry.pair
      entry.pair = null
      try {
        // Charge before any async work, even if the socket closes during verification.
        save({ ...record, attempts: [...recent(), clock()] })
        const bytes = new Uint8Array(packet)
        const keys = await establish(pair, bytes.slice(0, 65), true, 'access/' + entry.channel)
        const plain = await keys.open(bytes.slice(65))
        try {
          if (
            !(await verify(
              new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain)
            ))
          )
            return false
          save({ ...record, attempts: [] })
          return true
        } finally {
          plain.fill(0)
        }
      } finally {
        busy = false
      }
    },
  }
}
