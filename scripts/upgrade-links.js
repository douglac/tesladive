// SPDX-License-Identifier: GPL-3.0-only
// Explicit, local upgrade for a combined hub and Mac. Normal server startup
// never imports old device directories or deletes data.
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { parseEnv } from 'node:util'
import { join } from 'node:path'
import { normalize, validToken, validEmail } from '../accounts.js'
import { launchOptions, deploymentKey } from '../config.js'
import { linkKeys, linkLifetime } from '../link-key.js'
import { local } from '../server.js'
import { linkStore, random, readPrivate } from '../store.js'

function addKey() {
  if (deploymentKey()) throw Error()
  const fd = openSync(
    '.env',
    constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK
  )
  try {
    const info = fstatSync(fd)
    if (
      !info.isFile() ||
      info.uid !== process.getuid() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      info.size > 32600
    )
      throw Error()
    const before = parseEnv(readFileSync(fd, 'utf8'))
    if (before.DIVE_LINK_KEY !== undefined) throw Error()
    const value = random()
    const addition = '\nDIVE_LINK_KEY=' + value + '\n'
    if (writeSync(fd, addition) !== addition.length) throw Error()
    fsyncSync(fd)
    if (deploymentKey() !== value) throw Error()
  } finally {
    closeSync(fd)
  }
}

function migrate(mode, action) {
  if (!['--fixed', '--self-host', '--local', '--quick'].includes(mode)) throw Error()
  const { dir, publicOrigin, linkKey, emails } = launchOptions([mode])
  const names = ['screen-login-attempts.json', 'deliveries.json', 'computer.json', 'devices.json']
  // Validate the entire set before the first write or removal. Never print
  // parse errors, which can contain values from malformed private files.
  const existing = names.map((name) => readPrivate(dir, name, 1048576))
  const current = JSON.parse(existing[2])
  const devices = JSON.parse(existing[3])
  if (
    !Array.isArray(devices) ||
    devices.length !== 1 ||
    !validToken(current?.id) ||
    !validToken(current.secret) ||
    current.issuer !== local
  )
    throw Error()
  const device = devices[0]
  const email = normalize(device.email)
  if (
    !validEmail(email) ||
    email !== normalize(current.email) ||
    (emails && !emails.includes(email)) ||
    device.id !== current.id ||
    device.credential !== createHash('sha256').update(current.secret).digest('hex')
  )
    throw Error()
  if (action === '--check') return
  if (!linkKey) throw Error()
  const origin = publicOrigin || local
  const keys = linkKeys(linkKey, origin)
  const store = linkStore(dir, origin)
  const owner = keys.subject(email)
  if (action === '--migrate' && !store.linked) {
    store.set(keys.seal({ id: current.id, owner, until: Date.now() + linkLifetime }))
  }
  const validated = keys.open(linkStore(dir, origin).get())
  if (
    !validated ||
    validated.id !== current.id ||
    validated.owner !== owner ||
    validated.until <= Date.now()
  )
    throw Error()
  if (action === '--remove-legacy') {
    for (const [index, name] of names.entries()) {
      if (readPrivate(dir, name, 1048576) !== existing[index]) throw Error()
    }
    for (const [index, name] of names.entries())
      if (existing[index] !== undefined) unlinkSync(join(dir, name))
  }
}

try {
  const [action, mode, ...extra] = process.argv.slice(2)
  if (extra.length) throw Error()
  if (action === '--create-key' && !mode) {
    addKey()
    console.log('Created the private hub key. Existing settings are unchanged.')
  } else {
    const messages = {
      '--check': 'One local link verified. No files changed.',
      '--migrate': 'Verified the new Mac key. Check the running app before removing old files.',
      '--remove-legacy': 'Verified the new Mac key and removed the old local records.',
    }
    if (!Object.hasOwn(messages, action)) throw Error()
    migrate(mode, action)
    console.log(messages[action])
  }
} catch {
  console.error(
    'Upgrade could not be verified. Check the mode, private file permissions and matching local link.'
  )
  process.exitCode = 1
}
