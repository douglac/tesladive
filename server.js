// SPDX-License-Identifier: GPL-3.0-only
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { WebSocketServer } from 'ws'
import { Failure, reject } from './accounts.js'
import { hub } from './hub.js'
import { computer } from './computer.js'
import { webAssets, viewerRoot, viewerFiles } from './assets.js'

const loopback = '127.0.0.1'
export const local = 'http://127.0.0.1:4765'
const files = new Set(webAssets)
const privateActions = new Set([
  '/state',
  '/stop',
  '/unlink',
  '/attach',
  '/capture',
  '/click',
  '/unprepare',
])
const accountActions = new Set([
  '/api/request',
  '/api/verify',
  '/api/me',
  '/api/vehicle',
  '/api/security',
  '/api/enroll',
  '/api/remove',
  '/api/logout',
  '/api/logout-all',
])

export function checkOrigin(value) {
  if (!/^https:\/\/[a-z0-9.-]+$/.test(value) || new URL(value).origin !== value)
    throw Error('Use an HTTPS origin with no path or trailing slash.')
}
function cookie(req, key) {
  const parts = (req.headers.cookie || '')
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c.startsWith(key + '='))
  return parts.length === 1 ? parts[0].slice(key.length + 1) : ''
}
function bearer(req) {
  return /^Bearer (v1\.[\w-]{134})$/.exec(req.headers.authorization || '')?.[1]
}
async function json(req) {
  if (req.headers['content-type'] !== 'application/json') reject(415, 'json')
  let size = 0
  const parts = []
  for await (const part of req) {
    if ((size += part.length) > 2048) reject(413, 'size')
    parts.push(part)
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString())
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch {}
  reject(400, 'json')
}

export function createService({
  fleet,
  revocations,
  publicOrigin,
  quick = false,
  port = 4765,
  tunnelPort = 4766,
  dir,
  linkKey,
  clock = Date.now,
  send,
  emails,
  remoteHub,
  deviceName,
  linkPort = port,
  serverOnly = false,
  directOnly = false,
  allowRelay = false,
  serveWeb,
  menuKey,
  openScreenSharing,
  originReady = () => true,
} = {}) {
  const origin = 'http://' + loopback + ':' + port
  let site = remoteHub || publicOrigin || origin
  if (publicOrigin) checkOrigin(publicOrigin)
  if (remoteHub) {
    if (quick || publicOrigin) throw Error('Select only one mode.')
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(remoteHub)) checkOrigin(remoteHub)
  }
  if (serverOnly && (!publicOrigin || quick || remoteHub))
    throw Error('The server needs its own HTTPS origin.')
  const center =
    !remoteHub &&
    hub({
      revocations,
      dir,
      directOnly,
      allowRelay,
      issuer: publicOrigin || origin,
      linkKey,
      clock,
      send,
      emails,
    })
  const pc = serverOnly
    ? null
    : computer({
        dir,
        binding: remoteHub || publicOrigin || origin,
        clock,
        issuer: remoteHub || origin,
        site: () => site,
        deviceName,
        openScreenSharing: menuKey ? openScreenSharing : undefined,
      })
  const key = (external) => (external ? '__Host-dive' : 'dive_local_' + port)
  const limits = new Map()
  function admit(group, ip, count) {
    const id = group + '/' + ip
    let entry = limits.get(id)
    if (!entry || clock() >= entry.until) {
      if (!entry && limits.size >= 5000) return false
      entry = { count: 0, until: clock() + 60000 }
      limits.set(id, entry)
    }
    return ++entry.count <= count
  }
  function authorized(external, req) {
    const base = external ? site : origin
    if ((external && site === origin) || req.headers.host !== new URL(base).host) return
    const ip = external ? req.headers['cf-connecting-ip'] : req.socket.remoteAddress
    if (isIP(ip)) return { base, ip }
  }
  async function action(external, req, { base, ip }, res) {
    const { headers: h, url: path } = req
    if (path === '/computer-password') {
      if (
        external ||
        !pc ||
        !menuKey ||
        h.origin !== origin ||
        h['x-dive'] !== 'local' ||
        h['x-dive-menu'] !== menuKey
      )
        reject(404, 'missing')
      return pc.settings(await json(req))
    }
    if (!external && privateActions.has(path) && h.origin === origin && h['x-dive'] === 'local') {
      const menu = !!menuKey && h['x-dive-menu'] === menuKey
      if (path === '/state' && (!menuKey || menu))
        pc.poll(
          h['x-dive-availability'],
          menu && h['x-dive-clicks'] === 'on',
          menu && h['x-dive-prepare'] === 'on'
        )
      if (path === '/unprepare') {
        if (!menu) reject(404, 'missing')
        pc.cancelPreparation()
      }
      if (path === '/click') {
        if (!menu) reject(404, 'missing')
        return pc.click(await json(req))
      }
      if (path === '/capture') return pc.capture()
      if (path === '/attach') return pc.link(await json(req))
      if (path === '/stop') pc.stop()
      if (path === '/unlink') await pc.unlink()
      const state = pc.info()
      return {
        ...state,
        connected: state.connected && originReady(),
        mailReady: !!remoteHub || !!send,
      }
    }
    if (!center) reject(404, 'missing')
    const { auth } = center
    if (fleet && path === '/agent/vehicle' && h['x-dive'] === 'agent' && !h.origin) {
      const device = auth.device(bearer(req))
      if (!device) reject(401, 'login')
      if (!admit('vehicle-tool', device.id, 12)) reject(429, 'limit')
      return fleet.tool(device, await json(req), center.vehicleViewer)
    }
    if (h['x-dive'] === 'agent' && !h.origin && ['/agent/link', '/agent/remove'].includes(path)) {
      if (!admit('claim', ip, 30)) reject(429, 'limit')
      if (path === '/agent/link') {
        const { grant, name } = await json(req)
        return auth.claim(grant, name)
      }
      const device = auth.device(bearer(req))
      if (!device) reject(401, 'login')
      await auth.remove(device, device.id)
      return { ok: true }
    }
    if (
      !accountActions.has(path) ||
      h.origin !== base ||
      h['x-dive'] !== 'account' ||
      (!external && site !== origin)
    )
      reject(404, 'missing')
    const name = key(external)
    function setCookie(value) {
      res.setHeader(
        'Set-Cookie',
        name +
          '=' +
          value +
          '; Path=/; HttpOnly; SameSite=Strict' +
          (value ? '' : '; Max-Age=0') +
          (external ? '; Secure' : '')
      )
    }
    const token = cookie(req, name)
    if (!admit('api', ip, 180)) reject(429, 'limit')
    const data = await json(req)
    if (path === '/api/request') {
      if (!admit('mail', ip, 10)) reject(429, 'limit')
      return { request: await auth.request(data.email, ip) }
    }
    if (path === '/api/verify') {
      if (!admit('verify', ip, 20)) reject(429, 'limit')
      const next = auth.verify(data.request, data.code)
      if (next.second) return next
      const old = auth.session(token)
      if (old) auth.logout(old)
      setCookie(next)
      return { ok: true }
    }
    const login = auth.requireLogin(token)
    if (path === '/api/vehicle') {
      if (!fleet) reject(404, 'disabled')
      if (data.action !== 'pending' && !admit('vehicle', login.owner, 24)) reject(429, 'limit')
      return fleet.account(login, data, center.vehicleSession)
    }
    if (path === '/api/security') {
      if (data.email !== login.email) reject(403, 'login')
      if (!admit('security', login.email, 8)) reject(429, 'limit')
      return auth.security(login, data.action, data.code)
    }
    if (path === '/api/me')
      return {
        email: login.email,
        devices: center.list(login),
        ...(fleet ? { fleet: true } : {}),
        ...(auth.enabled(login) ? { twoFactor: true } : {}),
      }
    if (path === '/api/enroll') return { email: login.email, grant: auth.enroll(login) }
    if (path === '/api/remove') await auth.remove(login, data.id)
    else {
      auth.logout(login, path === '/api/logout-all')
      setCookie('')
    }
    return { ok: true }
  }
  async function serve(external, req, res) {
    const route = authorized(external, req)
    const missing = () => res.writeHead(404).end()
    if (!route) return missing()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    if (external && req.headers['x-forwarded-proto'] !== 'https') {
      if (req.method !== 'GET' || req.url !== '/' || req.headers['x-forwarded-proto'] !== 'http')
        return missing()
      return res.writeHead(308, { Location: site + '/' }).end()
    }
    if (external) res.setHeader('Strict-Transport-Security', 'max-age=31536000')
    // Optional Next.js site. Keep account, Mac, viewer and socket routes on Dive.
    if (serveWeb && (external || site === origin) && ['GET', 'HEAD'].includes(req.method)) {
      const path = req.url.split('?')[0]
      if (['/', '/index.html', '/app/'].includes(path))
        return res.writeHead(302, { Location: '/app' }).end()
      if (path === '/stream') req.url = '/index.html'
      if (path === '/app' || /^\/app\/(?:_next\/static|media)\//.test(path))
        return serveWeb(req, res)
    }
    if (req.method === 'POST') {
      res.setHeader('Content-Type', 'application/json')
      try {
        res.end(JSON.stringify(await action(external, req, route, res)))
      } catch (e) {
        res.statusCode = e instanceof Failure ? e.status : 500
        res.end(JSON.stringify({ error: e instanceof Failure ? e.message : 'server' }))
      }
      return
    }
    if (req.method !== 'GET' || !req.url.startsWith('/')) return missing()
    if (!external && req.url === '/' && site !== origin)
      return res.writeHead(302, { Location: site + '/' }).end()
    const host = !external && req.url === '/mac'
    // Keep the previous loopback path for older dashboards during upgrades.
    const link = !external && (req.url === '/link-computer' || req.url === '/vincular')
    const name = host || link || req.url === '/' ? 'index.html' : req.url.slice(1)
    if (name === 'LICENSE') {
      const license = await readFile(new URL('./LICENSE', import.meta.url))
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end(license)
    }
    if (name.startsWith('novnc/')) {
      const path = name.slice(6)
      if (!viewerFiles.has(path)) return missing()
      const bytes = await readFile(new URL(viewerRoot + path, import.meta.url))
      res.writeHead(200, {
        'Content-Type': path.endsWith('.js')
          ? 'text/javascript; charset=utf-8'
          : 'text/plain; charset=utf-8',
      })
      return res.end(bytes)
    }
    if (!files.has(name)) return missing()
    const file = await readFile(new URL('./web/' + name, import.meta.url))
    if (name === 'supercharger.webp' || name === 'tesla-dive-white.svg') {
      if (external) return missing()
      res.writeHead(200, {
        'Content-Type': name.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      })
      return res.end(file)
    }
    const mime = name.endsWith('.js')
      ? 'text/javascript'
      : name.endsWith('.css')
        ? 'text/css'
        : 'text/html'
    res.writeHead(200, {
      'Content-Type': mime + '; charset=utf-8',
      'Permissions-Policy':
        'camera=(), geolocation=(), display-capture=(), microphone=' +
        (host || link ? '()' : '(self)'),
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob:" +
        (link ? " 'self'" : '') +
        "; connect-src 'self' " +
        route.base.replace(/^http/, 'ws') +
        "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    })
    res.end(
      name === 'index.html'
        ? file
            .toString()
            .replace(
              '</html>',
              serveWeb && !link && !host
                ? '<script type="module" src="/viewer-theme.js"></script></html>'
                : '</html>'
            )
            .replace('ROLE', host ? 'mac' : link ? 'link' : 'car')
            .replace('STUN_URL', site !== origin ? 'stun:stun.cloudflare.com:3478' : '')
            .replace('HUB_ORIGIN', site)
            .replace('LOCAL_ORIGIN', 'http://127.0.0.1:' + linkPort)
        : file
    )
  }

  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 524320,
    perMessageDeflate: false,
  })
  function listener(external) {
    const server = http.createServer(
      { requestTimeout: 12000, headersTimeout: 10000 },
      (req, res) => {
        serve(external, req, res).catch(() => res.destroy())
      }
    )
    server.on('upgrade', async (req, socket, head) => {
      const route = authorized(external, req)
      if (
        !route ||
        (external && req.headers['x-forwarded-proto'] !== 'https') ||
        sockets.clients.size >= 150 ||
        !admit('socket', route.ip, 30)
      )
        return socket.destroy()
      const h = req.headers
      let start
      if (!external && req.url === '/host' && h.origin === origin) start = pc.host
      else if (
        !external &&
        req.url === '/prepare' &&
        !h.origin &&
        menuKey &&
        h['x-dive-menu'] === menuKey &&
        openScreenSharing
      )
        start = pc.prepare
      else if (center && req.url === '/agent' && !h.origin) {
        const device = center.auth.device(bearer(req))
        start = (ws) => (device ? center.agent(ws, device) : ws.close(4004))
      } else if (
        center &&
        req.url === '/link' &&
        h.origin === route.base &&
        (external || site === origin)
      ) {
        const login = center.auth.session(cookie(req, key(external)))
        if (!login)
          return socket.end(
            'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
          )
        start = (ws) => center.view(ws, login)
      } else return socket.destroy()
      sockets.handleUpgrade(req, socket, head, (ws) => {
        ws.alive = true
        let since = clock(),
          count = 0,
          bytes = 0
        ws.on('error', () => ws.terminate())
        ws.on('pong', () => {
          ws.alive = true
        })
        ws.on('message', (data) => {
          if (clock() - since >= 1000) {
            since = clock()
            count = bytes = 0
          }
          bytes += data.length
          if (++count > 100 || bytes > 7 * 1024 * 1024) ws.terminate()
        })
        start(ws)
      })
    })
    return server
  }
  let seconds = 0
  const timer = setInterval(() => {
    pc?.tick()
    if (center) center.tick()
    for (const [entry, item] of limits) if (item.until <= clock()) limits.delete(entry)
    if (++seconds % 10 !== 0) return
    for (const ws of sockets.clients) {
      if (!ws.alive) ws.terminate()
      else if (ws.readyState === 1) {
        ws.alive = false
        ws.ping()
      }
    }
  }, 1000).unref()
  const server = listener(serverOnly)
  const tunnel = !serverOnly && (quick || publicOrigin) && listener(true)
  server.publish = (value) => {
    if (!quick || site !== origin || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(value))
      throw Error('Invalid origin')
    site = value
  }
  server.tunnel = tunnel
  server.once('listening', () => {
    if (tunnel) tunnel.listen(tunnelPort, loopback)
    pc?.connect()
  })
  // HTTP emits close after all sockets close. The Mac itself may still be connected.
  const close = server.close.bind(server)
  server.close = (callback) => {
    clearInterval(timer)
    pc?.close()
    for (const ws of sockets.clients) ws.terminate()
    if (tunnel?.listening) tunnel.close()
    return close(callback)
  }
  return server
}
