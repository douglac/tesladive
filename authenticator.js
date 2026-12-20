// SPDX-License-Identifier: GPL-3.0-only
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// RFC 6238, standard authenticator profile: SHA-1, 30 seconds, six digits.
export function totp(key, counter) {
  const moving = Buffer.alloc(8)
  moving.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', key).update(moving).digest()
  const value = mac.readUInt32BE(mac[19] & 15) & 0x7fffffff
  return String(value % 1000000).padStart(6, '0')
}

export function enrollmentKey() {
  const bytes = randomBytes(20)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let secret = ''
  for (let i = 0; i < bytes.length; i += 5) {
    const chunk = bytes.readUIntBE(i, 5)
    for (let shift = 35; shift >= 0; shift -= 5)
      secret += alphabet[Math.floor(chunk / 2 ** shift) % 32]
  }
  return { key: bytes.toString('hex'), secret }
}

export function matchCounter(factor, code, now) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return
  const step = Math.floor(now / 30000)
  for (const counter of [step, step - 1, step + 1]) {
    if (counter < 0 || counter <= factor.last) continue
    if (
      timingSafeEqual(Buffer.from(totp(Buffer.from(factor.key, 'hex'), counter)), Buffer.from(code))
    )
      return counter
  }
}
