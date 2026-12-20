// SPDX-License-Identifier: GPL-3.0-only
import { constants, openSync, closeSync, fstatSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { normalize, validEmail } from './accounts.js'
import { fixed } from './tunnel.js'
import { checkOrigin } from './server.js'

function readPrivate(file) {
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077 || info.size > 32768)
      throw Error()
    return parseEnv(readFileSync(fd, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT')
      throw Error('Check the Tesla Dive .env file and its permissions (600).')
    return {}
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function mailConfig(file = '.env', env = process.env) {
  const config = readPrivate(file)
  const key = env.RESEND_API_KEY ?? config.RESEND_API_KEY
  const from = normalize(env.RESEND_FROM ?? config.RESEND_FROM)
  const list = env.DIVE_EMAILS ?? config.DIVE_EMAILS
  const emails = list?.split(',').map(normalize)
  if (emails && !emails.every(validEmail))
    throw Error('Check the allowed addresses in DIVE_EMAILS.')
  if (key && !/^re_[a-zA-Z0-9_-]{16,}$/.test(key)) throw Error('Check the Resend configuration.')
  if ((key || from) && !validEmail(from))
    throw Error('Set RESEND_FROM to a verified sender address.')
  return { key, emails, from }
}

export function deploymentKey(file = '.env', env = process.env) {
  const value = env.DIVE_LINK_KEY ?? readPrivate(file).DIVE_LINK_KEY
  if (!value) return undefined
  if (!/^[\w-]{43}$/.test(value) || Buffer.from(value, 'base64url').toString('base64url') !== value)
    throw Error('Check DIVE_LINK_KEY.')
  return value
}

// A machine that only shares its screen never needs the operator's email API key.
export function launchOptions(args, env = process.env, file = '.env') {
  const roles = [
    '--cloud',
    '--agent',
    '--connect',
    '--local',
    '--fixed',
    '--quick',
    '--self-host',
    '--server',
    '--cloud-server',
    '--verify-local',
  ]
  const selected = args.filter((a) => roles.includes(a))
  if (selected.length > 1 || args.some((a) => ![...roles, '--managed', '--no-menu'].includes(a)))
    throw Error('Select only one Tesla Dive mode.')
  const [mode = '--local'] = selected
  if (mode === '--verify-local') return { port: 14870 }
  if (mode === '--cloud' || mode === '--agent')
    return { dir: '.dive', remoteHub: fixed.publicOrigin }
  const own = mode === '--connect' || mode === '--server' || mode === '--self-host'
  let origin
  if (own) {
    origin = env.DIVE_SERVER_URL ?? readPrivate(file).DIVE_SERVER_URL
    if (!origin) throw Error('Set DIVE_SERVER_URL to the HTTPS origin of your server.')
    checkOrigin(origin)
  }
  if (mode === '--connect') return { dir: '.dive', remoteHub: origin }
  const { key, from, emails } = mailConfig(file, env)
  if (!key) throw Error('Set RESEND_API_KEY and RESEND_FROM on the server.')
  const common = { dir: '.dive', key, from, emails, linkKey: deploymentKey(file, env) }
  // Standalone production hub behind the gateway, without a local Mac agent.
  if (mode === '--cloud-server') {
    if (!common.linkKey) throw Error('Set DIVE_LINK_KEY on the cloud server.')
    return {
      ...common,
      publicOrigin: fixed.publicOrigin,
      serverOnly: true,
      port: fixed.tunnelPort,
      linkPort: 4765,
      directOnly: true,
      allowRelay: true,
    }
  }
  if (mode === '--fixed') {
    if (args.includes('--managed') && env.DIVE_DEDICATED_OPERATOR === '1')
      return { ...common, ...fixed, port: 4768, linkPort: 4765, directOnly: true, allowRelay: true }
    return { ...common, ...fixed }
  }
  if (mode === '--quick') return { ...common, quick: true }
  if (mode === '--server')
    return {
      ...common,
      publicOrigin: origin,
      serverOnly: true,
      port: 4766,
      linkPort: 4765,
      allowRelay: true,
    }
  if (mode === '--self-host') return { ...common, publicOrigin: origin, allowRelay: true }
  // Old launches with PUBLIC_ORIGIN explicitly set keep working.
  return { ...common, publicOrigin: env.PUBLIC_ORIGIN || undefined }
}
