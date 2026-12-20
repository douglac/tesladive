// SPDX-License-Identifier: GPL-3.0-only
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'

// Keep all fixtures in an ignored directory. A clean checkout has no build output yet.
export function testDirectory(t) {
  mkdirSync('artifacts', { recursive: true })
  const dir = mkdtempSync('artifacts/dive-test-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
