// SPDX-License-Identifier: GPL-3.0-only
// Single-use Mac helper. Only the native menu writes its anonymous input pipe.
// No command-line credentials, files, clipboard, hub or viewer are involved.
import { WebSocket } from 'ws'

// The pinned noVNC crypto module expects the browser Web Crypto global.
globalThis.window = { crypto: globalThis.crypto }

async function respond(challenge, fields) {
  const { default: legacyCrypto } =
    await import('./node_modules/@novnc/novnc/core/crypto/crypto.js')
  if (challenge.length < 4) throw Error()
  const size = challenge.readUInt16BE(2)
  if (size < 64 || size > 512 || challenge.length !== 4 + 2 * size) throw Error()
  const pair = legacyCrypto.generateKey(
    { name: 'DH', g: challenge.subarray(0, 2), p: challenge.subarray(4, 4 + size) },
    false,
    ['deriveBits']
  )
  const shared = legacyCrypto.deriveBits(
    { name: 'DH', public: challenge.subarray(4 + size) },
    pair.privateKey,
    size * 8
  )
  // Apple Remote Desktop authentication (RFB type 30) on loopback only.
  // Use noVNC's existing implementations for this legacy wire format.
  const key = await legacyCrypto.digest('MD5', shared)
  const cipher = await legacyCrypto.importKey('raw', key, { name: 'AES-ECB' }, false, ['encrypt'])
  const proof = await legacyCrypto.encrypt({ name: 'AES-ECB' }, cipher, fields)
  return Buffer.concat([proof, legacyCrypto.exportKey('raw', pair.publicKey)])
}

const input = Buffer.alloc(36 + 128)
function finish(code) {
  input.fill(0)
  process.exit(code)
}
setTimeout(() => finish(1), 15000)
try {
  let size = 0
  for await (const part of process.stdin) {
    if (size + part.length > input.length) finish(1)
    size += part.copy(input, size)
    part.fill(0)
  }
  const menu = input.toString('ascii', 0, 36)
  if (size !== input.length || !/^[\da-f-]{36}$/i.test(menu)) finish(1)
  const fields = input.subarray(36)
  for (const start of [0, 64]) {
    if (fields.subarray(start, start + 64).indexOf(0) <= 0) finish(1)
  }
  // Production always uses the menu's fixed loopback service. Tests use a
  // separate service with an in-memory RFB peer and a synthetic menu token.
  const port = process.argv[2] === '--verify-local' ? 14887 : 4765
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/prepare', {
    headers: { 'X-Dive-Menu': menu },
    perMessageDeflate: false,
    maxPayload: 1028,
    handshakeTimeout: 3000,
  })
  let phase = 'challenge'
  socket.on('error', () => finish(1))
  socket.on('close', (code) =>
    finish(code === 1000 && phase === 'confirmed' ? 0 : code === 4011 ? 2 : 1)
  )
  socket.on('message', async (data, binary) => {
    if (phase === 'result' && !binary && data.toString() === 'ready') {
      phase = 'confirmed'
      return socket.send('confirm')
    }
    if (phase !== 'challenge' || !binary) finish(1)
    phase = 'answering'
    try {
      const reply = await respond(data, fields)
      input.fill(0)
      phase = 'result'
      socket.send(reply)
    } catch {
      finish(1)
    }
  })
} catch {
  finish(1)
}
