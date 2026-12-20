// SPDX-License-Identifier: GPL-3.0-only
import { copyFileSync, constants, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { webAssets, viewerRoot, viewerFiles } from '../assets.js'

// Never copy a checkout, a home directory, the entire npm tree, or build-time paths.
const output = process.argv[2]
if (!output) throw Error('Expected a fresh runtime directory')
mkdirSync(output)
function copy(name) {
  if (!lstatSync(name).isFile()) throw Error('Runtime source must be a regular file.')
  const target = join(output, name)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(name, target, constants.COPYFILE_EXCL)
}
for (const name of [
  'accounts.js',
  'authenticator.js',
  'assets.js',
  'computer.js',
  'computer-password.js',
  'config.js',
  'hub.js',
  'link-key.js',
  'mac.js',
  'mac-auth.js',
  'resend.js',
  'server.js',
  'screen-login.js',
  'store.js',
  'tunnel.js',
  'dashboard.js',
  'package.json',
  'LICENSE',
])
  copy(name)
const { dashboardFiles } = await import('../dashboard.js')
for (const name of (await dashboardFiles()).values()) copy(name)
for (const name of [
  'next/license.md',
  'react/LICENSE',
  'react-dom/LICENSE',
  'scheduler/LICENSE',
  'qrcode.react/LICENSE',
  'styled-jsx/license.md',
])
  copy('dashboard/node_modules/' + name)
for (const name of webAssets) copy('web/' + name)
for (const name of viewerFiles) copy(viewerRoot + name)
copy(viewerRoot + 'package.json')
const dependency = 'node_modules/ws/'
for (const name of ['LICENSE', 'package.json', 'index.js', 'browser.js', 'wrapper.mjs'])
  copy(dependency + name)
for (const file of readdirSync(dependency + 'lib')) {
  if (/^[a-z-]+\.js$/.test(file)) copy(dependency + 'lib/' + file)
}
