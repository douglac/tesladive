// SPDX-License-Identifier: GPL-3.0-only
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, lstatSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { verifyRuntime, verifyNodeLicense } from '../mac/verify-runtime.js'

// Look at the actual Git index. Never walk developer data and never print matches.
const maxBytes = 16 * 1024 * 1024
const git = (...args) => execFileSync('git', args, { maxBuffer: maxBytes })
const forbidden =
  /(^|\/)(\.env[^/]*|\.context|\.dive|\.tunnel|\.access\.json[^/]*|\.netrc|\.npmrc|authenticators\.json[^/]*|protected-text[^/]*|[^/]*credentials[^/]*\.json|[^/]+\.(?:pem|key|cer|crt|p12|p8|pfx|jks|keychain[^/]*|log|har|pcap[^/]*|db(?:-[^/]*)?|sqlite[^/]*|ips|crash|mobileprovision|provisionprofile|mobileconfig))($|\/)/i
const generated =
  /(^|\/)(node_modules|artifacts|dist|coverage|\.build|\.next|[^/]+\.(?:app|bundle|dmg|zip|tgz|tar\.gz))(\/|$)/i
const patterns = [
  /\bv1\.[\w-]{134}\b/,
  /\bDIVE_LINK_KEY\s*=\s*[\w-]{43}\b/,
  /\bre_[a-zA-Z0-9_-]{16,}/,
  /\b(?:github_pat_|gh[pousr]_)[a-zA-Z0-9_]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:TunnelSecret|AccountTag)["']?\s*:\s*["'][a-zA-Z0-9+/=_-]{20,}/,
  /(?:\/Users\/|\/home\/)[\w.-]+\//,
  /https:\/\/[\w.-]+\/#[-\w]{22}\b/,
]
let checked = 0
function inspect(file, read, source) {
  const template = source && file === '.env.example'
  if ((!template && forbidden.test(file)) || (source && generated.test(file))) {
    throw Error('Private data or build output detected. Review staged file names.')
  }
  const data = read()
  if (data.length > maxBytes) throw Error('File too large for automatic review.')
  const text = data.toString('latin1')
  if (patterns.some((rule) => rule.test(text)))
    throw Error('Possible credential or machine path in ' + file + '. Values withheld.')
  if (template && text.split(/\r?\n/).some((line) => !/^\s*(?:#.*|[A-Z_]+=)?$/.test(line)))
    throw Error('Keep values blank in the environment template.')
  if (
    source &&
    /\.(js|mjs|jsx|swift|css|sh|html)$/.test(file) &&
    !text.slice(0, 160).includes('SPDX-License-Identifier: GPL-3.0-only')
  )
    throw Error('Missing license identifier in ' + file)
  checked++
}
if (process.argv[2] === '--bundle') {
  const root = 'artifacts/Tesla Dive.app'
  const helper = 'Contents/Helpers/node'
  // Sparkle uses a versioned framework. Never follow links during the scan.
  const framework = 'Contents/Frameworks/Sparkle.framework'
  const links = new Map([[join(framework, 'Versions/Current'), 'B']])
  for (const name of [
    'Autoupdate',
    'Headers',
    'Modules',
    'PrivateHeaders',
    'Resources',
    'Sparkle',
    'Updater.app',
    'XPCServices',
  ])
    links.set(join(framework, name), 'Versions/Current/' + name)
  let runtimeFound = false
  function visit(dir) {
    for (const name of readdirSync(join(root, dir))) {
      const file = join(dir, name)
      const path = join(root, file)
      const info = lstatSync(path)
      if (info.isSymbolicLink() && links.get(file) === readlinkSync(path)) continue
      if (info.isDirectory()) visit(file)
      else if (!info.isFile()) throw Error('Unexpected link or special file in app.')
      else if (file === helper) {
        verifyRuntime(path, info)
        runtimeFound = true
        checked++
      } else {
        if (info.size > maxBytes) throw Error('File too large for automatic review.')
        inspect(file, () => readFileSync(path), false)
      }
    }
  }
  visit('')
  if (!runtimeFound) throw Error('Missing embedded Node runtime.')
  const notice = join(root, 'Contents/Resources/Sparkle-LICENSE.txt')
  if (!readFileSync(notice, 'utf8').includes('Copyright')) throw Error('Missing Sparkle notice.')
  verifyNodeLicense(join(root, 'Contents/Resources/Node-LICENSE.txt'))
  for (const name of [
    'LICENSE',
    'node_modules/ws/LICENSE',
    'node_modules/@novnc/novnc/LICENSE.txt',
    'node_modules/@novnc/novnc/AUTHORS',
    'node_modules/@novnc/novnc/docs/LICENSE.MPL-2.0',
    'node_modules/@novnc/novnc/docs/LICENSE.BSD-2-Clause',
    'node_modules/@novnc/novnc/docs/LICENSE.BSD-3-Clause',
    'node_modules/@novnc/novnc/docs/LICENSE.OFL-1.1',
    'node_modules/@novnc/novnc/vendor/pako/LICENSE',
    'node_modules/@novnc/novnc/core/rfb.js',
    'dashboard.js',
    'dashboard/.next/server/app/index.html',
    'dashboard/node_modules/next/license.md',
    'dashboard/node_modules/react/LICENSE',
    'dashboard/node_modules/react-dom/LICENSE',
    'dashboard/node_modules/scheduler/LICENSE',
    'dashboard/node_modules/qrcode.react/LICENSE',
    'dashboard/node_modules/styled-jsx/license.md',
    'mac.js',
    'mac-auth.js',
    'web/index.html',
    'web/client.js',
    'web/clicks.js',
    'web/typing.js',
    'web/reconnect.js',
    'web/unlock.js',
    'web/access.js',
    'computer.js',
    'computer-password.js',
    'link-key.js',
    'server.js',
    'screen-login.js',
  ]) {
    const path = join(root, 'Contents/Resources/runtime', name)
    if (!readFileSync(name).equals(readFileSync(path)))
      throw Error('Rebuild the app before checking ' + name)
  }
} else {
  for (const item of git('ls-files', '--stage', '-z').toString().split('\0')) {
    if (!item) continue
    const parts = /^100(?:644|755) ([0-9a-f]+) 0\t([^\r\n]+)$/.exec(item)
    if (!parts) throw Error('Unexpected file mode or unresolved Git conflict.')
    const [, oid, file] = parts
    inspect(file, () => git('cat-file', 'blob', oid), true)
  }
}
if (!checked) throw Error('No files to review.')
console.log('Checked ' + checked + ' files. No private paths or known credential formats found.')
