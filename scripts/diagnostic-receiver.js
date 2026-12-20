// SPDX-License-Identifier: GPL-3.0-only
// Temporary loopback receiver behind a dedicated HTTPS tunnel. No raw browser logs.
import http from 'node:http'
const names = [
  'browser',
  'storage',
  'viewer',
  'modules',
  'style',
  'account',
  'screen',
  'socket',
  'crypto',
  'ice',
  'channel',
]
const safe =
  /^(?:ok|wait|timeout|failed|missing|login|dashboard|hidden|error|blocked|offline|online|unknown|host|srflx|both|none|[1-5]\d\d|(?:access|login|secure|audio|media|direct|clicks|typing|reconnect|client)\.js|chrome-\d{2,3})$/
let count = 0
const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 8000 }, (req, res) => {
  if (
    req.method !== 'POST' ||
    req.url !== '/report' ||
    req.headers.origin !== 'https://tesladive.ai' ||
    req.headers['content-type'] !== 'text/plain' ||
    !(Number(req.headers['content-length']) <= 320) ||
    count >= 120
  )
    return res.writeHead(403).end()
  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    const values = body.split(',')
    if (values.length !== names.length || !values.every((v) => safe.test(v)))
      return res.writeHead(400).end()
    count++
    console.log(new Date().toISOString(), names.map((n, i) => n + '=' + values[i]).join(' '))
    res
      .writeHead(204, {
        'Access-Control-Allow-Origin': 'https://tesladive.ai',
        'Cache-Control': 'no-store',
      })
      .end()
  })
})
server.listen(15493, '127.0.0.1')
setTimeout(() => server.close(), 7200000)
