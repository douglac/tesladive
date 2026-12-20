// SPDX-License-Identifier: GPL-3.0-only
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'

// The Mac keeps one opaque capability. The hub never writes a device directory.
// This format contains only two opaque identifiers and an expiry, never a name,
// email, Screen Sharing login, OTP or browser session.
const day = 86400000
export const linkLifetime = day
const aad = Buffer.from('Tesla Dive link v1')
export const validLink = (value) =>
  typeof value === 'string' &&
  /^v1\.[\w-]{134}$/.test(value) &&
  Buffer.from(value.slice(3), 'base64url').toString('base64url') === value.slice(3)

export function linkKeys(key, issuer) {
  const root = key === undefined ? randomBytes(32) : Buffer.from(key, 'base64url')
  if (root.length !== 32 || (key !== undefined && root.toString('base64url') !== key))
    throw Error('Invalid DIVE_LINK_KEY.')
  const derive = (purpose) => hkdfSync('sha256', root, issuer, 'Tesla Dive v1 ' + purpose, 32)
  const sealKey = derive('link')
  const accountKey = derive('account')
  const subject = (email) => createHmac('sha256', accountKey).update(email).digest('base64url')
  function seal({ id, owner, until }) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', sealKey, nonce)
    cipher.setAAD(aad)
    const body = Buffer.alloc(72)
    if (body.write(id, 0, 'base64url') !== 32 || body.write(owner, 32, 'base64url') !== 32)
      throw Error('Invalid link identifiers.')
    body.writeBigUInt64BE(BigInt(until), 64)
    const sealed = Buffer.concat([nonce, cipher.update(body), cipher.final(), cipher.getAuthTag()])
    return 'v1.' + sealed.toString('base64url')
  }
  function open(secret) {
    if (!validLink(secret)) return
    const data = Buffer.from(secret.slice(3), 'base64url')
    try {
      const cipher = createDecipheriv('aes-256-gcm', sealKey, data.subarray(0, 12))
      cipher.setAAD(aad)
      cipher.setAuthTag(data.subarray(-16))
      const body = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()])
      return {
        id: body.toString('base64url', 0, 32),
        owner: body.toString('base64url', 32, 64),
        until: Number(body.readBigUInt64BE(64)),
      }
    } catch {
      return undefined
    }
  }
  return { subject, seal, open }
}
