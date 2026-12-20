// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { negotiate } from '../web/direct.js'

test('private candidates require a matching public address in STUN mode', async (t) => {
  let pc
  globalThis.RTCPeerConnection = class {
    constructor(options) {
      this.servers = options.iceServers
      pc = this
    }
    createDataChannel() {
      return {}
    }
    createOffer() {
      return Promise.resolve({ type: 'offer' })
    }
    setLocalDescription() {}
    addIceCandidate() {}
    close() {}
  }
  t.after(() => delete globalThis.RTCPeerConnection)
  const sent = []
  const peer = negotiate(
    true,
    ({ ice }) => {
      if (ice) sent.push(ice.candidate)
    },
    null,
    null,
    () => assert.fail(),
    'stun:example.test',
    ['192.168.1.2']
  )
  const candidate = (address, type) => ({
    candidate: 'candidate:1 1 udp 1 ' + address + ' 5000 typ ' + type,
  })
  const emit = (addr, type) =>
    pc.onicecandidate({ candidate: { toJSON: () => candidate(addr, type) } })
  emit('hidden.local', 'host')
  emit('192.0.2.1', 'srflx')
  await peer.receive({ ice: candidate('192.0.2.2', 'srflx') })
  assert.equal(sent.length, 2)
  await peer.receive({ ice: candidate('192.0.2.1', 'srflx') })
  assert.equal(sent[2], candidate('192.168.1.2', 'host').candidate)
  await peer.receive({ ice: candidate('192.0.2.1', 'srflx') })
  assert.equal(sent.length, 3)
  peer.close()
  const cloud = negotiate(false, null, null, null, null, 'stun:stun.cloudflare.com:3478')
  assert.deepEqual(
    pc.servers.map((s) => s.urls),
    ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302']
  )
  cloud.close()
  const local = negotiate(false, null, null, null, null, '')
  assert.deepEqual(pc.servers, [])
  local.close()
})
