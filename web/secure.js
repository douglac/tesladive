// SPDX-License-Identifier: GPL-3.0-only
// Derive independent directional keys bound to the random session ID.
const utf = new TextEncoder()
const join = (...parts) => {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    bytes.set(p, offset)
    offset += p.length
  }
  return bytes
}
const hash = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
export async function commitment(bytes) {
  return Array.from(await hash(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
}

export async function identity() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ])
  const bytes = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  return { bytes, key: pair.privateKey }
}

export async function establish(me, other, host, code) {
  if (other.length !== 65 || other[0] !== 4) throw Error()
  const pub = await crypto.subtle.importKey(
    'raw',
    other,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  )
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, me.key, 256)
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  const peers = host ? [me.bytes, other] : [other, me.bytes]
  const salt = await hash(join(utf.encode('Tesla Dive v3/' + code), ...peers))
  const params = (label) => ({ name: 'HKDF', hash: 'SHA-256', salt, info: utf.encode(label) })
  async function channel(label, sending) {
    const key = await crypto.subtle.deriveKey(
      params(label),
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      [sending ? 'encrypt' : 'decrypt']
    )
    let seq = 0
    return async (data) => {
      if (sending) {
        if (seq === 0xffffffff) throw Error()
        const iv = new Uint8Array(12)
        new DataView(iv.buffer).setUint32(8, ++seq)
        const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
        return join(iv, new Uint8Array(encrypted))
      }
      if (data.length < 29) throw Error()
      const iv = data.slice(0, 12)
      const next = new DataView(iv.buffer).getUint32(8)
      if (next !== seq + 1) throw Error()
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data.subarray(12))
      seq = next
      return new Uint8Array(plain)
    }
  }
  return {
    seal: await channel(host ? 'mac' : 'car', true),
    open: await channel(host ? 'car' : 'mac', false),
    sealSignal: await channel(host ? 'mac-signal' : 'car-signal', true),
    openSignal: await channel(host ? 'car-signal' : 'mac-signal', false),
  }
}
