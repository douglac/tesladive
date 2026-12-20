// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { validLink } from './link-key.js'

export const random = () => randomBytes(32).toString('base64url')

function check(info, directory) {
  if (
    !(directory ? info.isDirectory() : info.isFile() && info.nlink === 1) ||
    info.uid !== process.getuid() ||
    info.mode & 0o077
  )
    throw Error('Check the private Dive folder (700) and file (600) permissions.')
}

export function readPrivate(dir, file, maxBytes) {
  let fd
  try {
    check(lstatSync(dir), true)
    fd = openSync(join(dir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    check(info, false)
    if (info.size > maxBytes) throw Error('Unexpected size for a private Dive file.')
    return readFileSync(fd, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// Only the agent uses this file. Bind the capability to its intended service
// before any connection attempt, including when switching between local modes.
export function linkStore(dir, issuer) {
  const prefix = createHash('sha256').update(issuer).digest('base64url') + '.'
  const name = 'computer.key'
  const path = dir && join(dir, name)
  let current = dir ? readPrivate(dir, name, 256) : undefined
  if (current !== undefined && (!/^[\w-]{43}\./.test(current) || !validLink(current.slice(44))))
    throw Error('Invalid Mac link file.')
  return {
    get linked() {
      return !!current
    },
    get: () => (current?.startsWith(prefix) ? current.slice(prefix.length) : undefined),
    set(value) {
      if (value !== null && !validLink(value)) throw Error('Invalid Mac link.')
      const next = value === null ? undefined : prefix + value
      if (path) {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        check(lstatSync(dir), true)
        if (next === undefined) rmSync(path, { force: true })
        else {
          const tmp = path + '.' + random()
          try {
            writeFileSync(tmp, next, { mode: 0o600, flag: 'wx', flush: true })
            renameSync(tmp, path)
          } finally {
            rmSync(tmp, { force: true })
          }
        }
      }
      current = next
    },
  }
}

export function record(dir, file, initial) {
  let current = initial
  const path = dir && join(dir, file)
  if (path) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const folder = lstatSync(dir)
    if (!folder.isDirectory() || folder.mode & 0o077)
      throw Error('Check the private Tesla Dive directory and its permissions (700).')
    try {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.mode & 0o077) throw Error()
      current = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT')
        throw Error('Check the private Tesla Dive files and their permissions (600).')
    }
  }
  return {
    get: () => current,
    set(value) {
      if (path && value != null) {
        const tmp = path + '.' + random()
        writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
        try {
          renameSync(tmp, path)
        } catch (e) {
          rmSync(tmp, { force: true })
          throw e
        }
      } else if (path) rmSync(path, { force: true })
      current = value
    },
  }
}
