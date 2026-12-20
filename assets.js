// SPDX-License-Identifier: GPL-3.0-only
import { readdirSync } from 'node:fs'
// This list is shared by the HTTP allowlist and the Mac packager.
// Private state lives outside the bundle and is never resolved from a URL.
export const webAssets = [
  'index.html',
  'style.css',
  'supercharger.webp',
  'tesla-dive-white.svg',
  'client.js',
  'viewer-theme.js',
  'access.js',
  'clicks.js',
  'typing.js',
  'reconnect.js',
  'login.js',
  'unlock.js',
  'secure.js',
  'audio.js',
  'mic.js',
  'media.js',
  'direct.js',
]

// The standalone server and packaged app serve the same pinned, unmodified
// noVNC modules. Never resolve arbitrary requests against node_modules.
export const viewerRoot = 'node_modules/@novnc/novnc/'
export const viewerFiles = new Set([
  'LICENSE.txt',
  'AUTHORS',
  'docs/LICENSE.MPL-2.0',
  'docs/LICENSE.BSD-2-Clause',
  'docs/LICENSE.BSD-3-Clause',
  'docs/LICENSE.OFL-1.1',
  'vendor/pako/LICENSE',
])
for (const part of ['core', 'vendor/pako/lib']) {
  const dir = new URL(viewerRoot + part + '/', import.meta.url)
  for (const name of readdirSync(dir, { recursive: true })) {
    if (/^(?:[\w-]+\/)*[\w-]+\.js$/.test(name)) viewerFiles.add(part + '/' + name)
  }
}
