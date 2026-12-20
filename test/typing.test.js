// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { typingHost } from '../web/typing.js'
import { testDirectory } from './temp.js'

test('Swift accepts editable targets and builds bounded text without posting key events', (t) => {
  const target = testDirectory(t) + '/check-typing'
  execFileSync('swiftc', [
    'mac/RemoteClicks.swift',
    'mac/RemoteTyping.swift',
    'test/RemoteTypingTests.swift',
    '-o',
    target,
  ])
  execFileSync(target)
})

test('typing requires the latest click and a focused field, including when detection replies arrive late', async () => {
  const results = [],
    edits = []
  let resolveFirst
  const first = new Promise((resolve) => {
    resolveFirst = resolve
  })
  const host = typingHost(
    async (action, data) => {
      if (action === 'detectInput') return data === '1' ? first : true
      if (action === 'edit') edits.push(JSON.parse(data))
      return action !== 'checkInput'
    },
    (message) => results.push(message)
  )
  const delayed = host.detect(1)
  host.dismiss()
  await host.detect(2)
  resolveFirst(true)
  await delayed
  assert.deepEqual(results, [{ type: 'field', id: 2, open: true }])
  await host.edit({ id: 1, op: 'enter' }, true)
  await host.edit({ id: 2, op: 'insert', text: 'example' }, true)
  await host.check()
  await host.edit({ id: 2, op: 'enter' }, true)
  assert.deepEqual(edits, [{ id: 2, op: 'insert', text: 'example' }])
  assert.deepEqual(results.at(-1), { type: 'field', id: 2, open: false })
})

test('a stale picture, shortcut or control character closes typing before reaching the app', async () => {
  const edits = []
  const host = typingHost(
    async (action) => {
      if (action === 'edit') edits.push(action)
      return true
    },
    () => {}
  )
  for (const [op, text, recent] of [
    ['insert', 'delayed', false],
    ['insert', 'a\nb', true],
    ['insert', 'x'.repeat(129), true],
    ['shortcut', '', true],
    ['backspace', 'not allowed', true],
  ]) {
    await host.detect(1)
    await host.edit({ id: 1, op, text }, recent)
    await host.edit({ id: 1, op: 'enter' }, true)
  }
  assert.deepEqual(edits, [])
})
