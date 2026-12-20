// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { clickReceiver, imagePoint } from '../web/clicks.js'
import { testDirectory } from './temp.js'

test('map letterbox, pillarbox, scroll and scaled image coordinates without clamping the edges', () => {
  let rect = { left: 0, top: 0, width: 1280, height: 900 }
  const canvas = { width: 1600, height: 900, getBoundingClientRect: () => rect }
  assert.equal(imagePoint(canvas, 640, 89), undefined)
  assert.deepEqual(imagePoint(canvas, 0, 90), { x: 0, y: 0 })
  assert.deepEqual(imagePoint(canvas, 320, 630), { x: 0.25, y: 0.75 })
  assert.equal(imagePoint(canvas, 400, 810), undefined)
  rect = { left: -400, top: -180, width: 1600, height: 720 }
  assert.deepEqual(imagePoint(canvas, 400, 180), { x: 0.5, y: 0.5 })
  assert.equal(imagePoint(canvas, 1040, 200), undefined)
  assert.equal(imagePoint(canvas, NaN, 200), undefined)
  rect.height = 0
  assert.equal(imagePoint(canvas, 0, 0), undefined)
})

test('only fresh, previously sent frames and valid coordinates can reach the native bridge', async () => {
  const actions = []
  let now = 0
  const receiver = clickReceiver(
    (action, point) => actions.push([action, JSON.parse(point)]),
    () => now
  )
  const click = { x: 0.2, y: 0.3, frame: 7, id: 1 }
  assert.equal(await receiver.receive(click), 'stale')
  receiver.frame(7)
  await assert.rejects(receiver.receive(click))
  for (const bad of [NaN, Infinity, null, -1, 1, '0.25', true]) {
    await assert.rejects(receiver.receive({ ...click, id: 2, x: bad }))
    await assert.rejects(receiver.receive({ ...click, id: 2, y: bad }))
  }
  await receiver.receive({ ...click, id: 2, button: 'right', key: 'x' })
  now = 2501
  assert.equal(await receiver.receive({ ...click, id: 3 }), 'stale')
  assert.deepEqual(actions, [['click', { id: 2, x: 0.2, y: 0.3 }]])
})

test('the Swift adapter builds a bounded click or private request without sending either', (t) => {
  const target = testDirectory(t) + '/check-clicks'
  execFileSync('swiftc', ['mac/RemoteClicks.swift', 'test/RemoteClickTests.swift', '-o', target])
  execFileSync(target)
})

test('gestures share frame freshness and ordering and only pass bounded fields', async () => {
  const sent = []
  let now = 0
  const receiver = clickReceiver(
    (_, data) => sent.push(JSON.parse(data)),
    () => now
  )
  receiver.frame(42)
  const scroll = { type: 'scroll', frame: 42, id: 1, x: 0.5, y: 0.25, dx: 0, dy: -150 }
  await receiver.receive({ ...scroll, button: 1 })
  await assert.rejects(receiver.receive(scroll))
  await assert.rejects(receiver.receive({ ...scroll, id: 2, dx: 481 }))
  await assert.rejects(receiver.receive({ ...scroll, id: 3, dy: 0 }))
  const drag = { ...scroll, type: 'drag', id: 4, endX: 0.1, endY: 0.4 }
  await assert.rejects(receiver.receive({ ...drag, endY: 1 }))
  await receiver.receive({ ...drag, id: 5 })
  now = 2501
  assert.equal(await receiver.receive({ ...drag, id: 6 }), 'stale')
  assert.deepEqual(sent, [
    { kind: 'scroll', id: 1, x: 0.5, y: 0.25, dx: 0, dy: -150 },
    { kind: 'drag', id: 5, x: 0.5, y: 0.25, endX: 0.1, endY: 0.4 },
  ])
})

test('Mission Control requires a fresh frame and passes only the sequence ID', async () => {
  const sent = []
  const receiver = clickReceiver((action, data) => sent.push([action, data]))
  const msg = { type: 'missionControl', frame: 7, id: 1 }
  assert.equal(await receiver.receive(msg), 'stale')
  receiver.frame(7)
  await assert.rejects(receiver.receive(msg))
  await receiver.receive({ ...msg, id: 2, x: 0.5, y: 0.1, data: 'ignored' })
  assert.deepEqual(sent, [['missionControl', '2']])
})
