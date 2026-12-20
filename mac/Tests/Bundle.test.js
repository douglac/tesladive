// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { testDirectory } from '../../test/temp.js'

const contents = 'artifacts/Tesla Dive.app/Contents'
const original = resolve(contents, 'Helpers/node')
function check(cwd) {
  return spawnSync(process.execPath, [resolve('scripts/check-source.js'), '--bundle'], {
    cwd,
    encoding: 'utf8',
  })
}

test('the current bundle passes without executing its runtime', () => {
  const result = check(process.cwd())
  assert.equal(result.status, 0, result.stderr)
})

test('the large-file exception requires the exact signed Node helper and license', (t) => {
  const cwd = testDirectory(t)
  const root = join(cwd, contents)
  const helper = join(root, 'Helpers/node')
  const license = join(root, 'Resources/Node-LICENSE.txt')
  mkdirSync(join(root, 'Helpers'), { recursive: true })
  mkdirSync(join(root, 'Resources'))
  function rejects(pattern) {
    const result = check(cwd)
    assert.equal(result.status, 1)
    assert.match(result.stderr, pattern)
  }

  rejects(/Missing embedded Node/)
  symlinkSync(original, helper)
  rejects(/Unexpected link/)
  unlinkSync(helper)
  copyFileSync(original, helper)
  chmodSync(helper, 0o644)
  rejects(/executable size, mode or architecture/)
  chmodSync(helper, 0o755)
  writeFileSync(license, 'incorrect')
  rejects(/Unexpected embedded Node license/)
  truncateSync(license, 16 * 1024 * 1024 + 1)
  rejects(/File too large for automatic review/)

  const fd = openSync(helper, 'r+')
  try {
    const byte = Buffer.alloc(1)
    readSync(fd, byte, 0, 1, 8192)
    byte[0] ^= 1
    writeSync(fd, byte, 0, 1, 8192)
  } finally {
    closeSync(fd)
  }
  rejects(/does not match the pinned official runtime/)
  truncateSync(helper, 1024)
  rejects(/executable size, mode or architecture/)
})
