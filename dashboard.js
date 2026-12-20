// SPDX-License-Identifier: GPL-3.0-only
import { readFile, readdir } from 'node:fs/promises'
import { extname } from 'node:path'

// Packaging and HTTP share a fixed map. Never use request paths as filenames.
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}
export async function dashboardFiles() {
  const files = new Map([['/app', 'dashboard/.next/server/app/index.html']])
  for (const [prefix, folder] of [
    ['/app/_next/static/', 'dashboard/.next/static/'],
    ['/app/media/', 'dashboard/public/media/'],
  ]) {
    for (const entry of await readdir(new URL(folder, import.meta.url), { recursive: true })) {
      if (Object.hasOwn(types, extname(entry))) files.set(prefix + entry, folder + entry)
    }
  }
  return files
}
export async function dashboard() {
  const files = await dashboardFiles()
  const html = await readFile(new URL(files.get('/app'), import.meta.url))
  return async (req, res) => {
    const path = req.url.split('?')[0]
    const file = files.get(path)
    if (!file) return res.writeHead(404).end()
    const home = path === '/app'
    const bytes = home ? html : await readFile(new URL(file, import.meta.url))
    res.writeHead(200, {
      'Content-Type': home ? 'text/html; charset=utf-8' : types[extname(file)],
      'Content-Length': bytes.length,
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    })
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }
}
