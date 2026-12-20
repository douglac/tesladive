// SPDX-License-Identifier: GPL-3.0-only
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import pg from 'pg'

// Serialize token rotation and changes to browser preferences across requests.
export function database(key, options = {}) {
  if (
    !key ||
    Buffer.from(key, 'base64url').length !== 32 ||
    Buffer.from(key, 'base64url').toString('base64url') !== key
  )
    throw Error('Set DIVE_FLEET_KEY to a separate 32-byte base64url key.')
  const secret = Buffer.from(key, 'base64url')
  const pool = new pg.Pool({
    host: '/var/run/postgresql',
    database: 'tesladive',
    user: 'tesladive',
    connectionTimeoutMillis: 3000,
    ...options,
  })
  pool.on('error', () => console.error('Fleet database unavailable'))
  return async (owner, run) => {
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      await db.query("SET LOCAL lock_timeout='5s'")
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [owner])
      const { rows } = await db.query('SELECT sealed FROM dive.fleet_accounts WHERE owner_id=$1', [
        owner,
      ])
      const data = rows[0]?.sealed
      let account = { browsers: {} }
      if (data) {
        const dec = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12))
        dec.setAAD(Buffer.from(owner))
        dec.setAuthTag(data.subarray(12, 28))
        account = JSON.parse(Buffer.concat([dec.update(data.subarray(28)), dec.final()]).toString())
      }
      const before = JSON.stringify(account)
      const result = await run(account)
      if (account.deleted)
        await db.query('DELETE FROM dive.fleet_accounts WHERE owner_id=$1', [owner])
      else if (before !== JSON.stringify(account)) {
        const iv = randomBytes(12)
        const enc = createCipheriv('aes-256-gcm', secret, iv)
        enc.setAAD(Buffer.from(owner))
        const body = Buffer.concat([enc.update(JSON.stringify(account)), enc.final()])
        await db.query(
          'INSERT INTO dive.fleet_accounts VALUES ($1,$2) ON CONFLICT (owner_id) DO UPDATE SET sealed=excluded.sealed',
          [owner, Buffer.concat([iv, enc.getAuthTag(), body])]
        )
      }
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      db.release()
    }
  }
}
