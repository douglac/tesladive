// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { testDirectory } from './temp.js'

test('select the requested screen, built-in or smallest screen and release a simulated session', (t) => {
  const target = testDirectory(t) + '/display'
  execFileSync('swiftc', ['mac/SingleDisplay.swift', 'test/SingleDisplayTests.swift', '-o', target])
  execFileSync(target)
})
