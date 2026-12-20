// SPDX-License-Identifier: GPL-3.0-only
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
try {
  const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
  const local = process.argv.includes('--agent')
  const config = local
    ? 'DIVE_SERVER_URL=\n'
    : template.replace(
        /^DIVE_LINK_KEY=$/m,
        'DIVE_LINK_KEY=' + randomBytes(32).toString('base64url')
      )
  writeFileSync('.env', config, {
    flag: 'wx',
    mode: 0o600,
  })
  console.log('Created .env for the current user. Edit it locally before starting your server.')
} catch (e) {
  if (e.code !== 'EEXIST') throw e
  console.error('An existing .env was left untouched.')
  process.exitCode = 1
}
