// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { testDirectory } from './temp.js'

test('display activity follows local opt-in, service, lock and quit without changing system power', (t) => {
  const target = testDirectory(t) + '/check-display'
  execFileSync('swiftc', [
    'mac/DisplayActivity.swift',
    'test/DisplayActivityTests.swift',
    '-o',
    target,
  ])
  execFileSync(target)
})
