// SPDX-License-Identifier: GPL-3.0-only
// One reliable ordered channel for all encrypted stream packets. No TURN.
export function negotiate(
  host,
  signal,
  onPacket,
  opened,
  failed,
  stun,
  lan = [],
  report = () => {}
) {
  if (stun && !stun.startsWith('stun:')) throw Error()
  const iceServers = stun ? [{ urls: stun }] : []
  if (stun === 'stun:stun.cloudflare.com:3478')
    iceServers.push({ urls: 'stun:stun.l.google.com:19302' })
  const pc = new RTCPeerConnection({ iceServers })
  let dc,
    closed = false,
    parts = [],
    size = 0
  const abort = () => {
    if (!closed) failed(pc.iceConnectionState === 'failed' ? 'ice-failed' : 'failed')
  }
  // WKWebView and Chrome may be unable to resolve each other's mDNS names.
  // Offer private interface candidates only to a paired peer with matching
  // STUN mapping (or in local mode without STUN). This is a routing hint.
  const local = new Set(),
    remote = new Set(),
    hidden = new Map()
  function observe(ice, ours) {
    if (closed || dc?.readyState === 'open') return
    const fields = ice.candidate.split(' ')
    const address = fields[4] || ''
    const family = address.includes(':') ? 'IPv6' : /^\d+\./.test(address) ? 'IPv4' : 'mDNS'
    report(
      'candidate',
      (ours ? 'Local ' : 'Peer ') + family + (fields[7] === 'srflx' ? ' STUN' : '')
    )
    if (!host || !lan.length) return
    if (fields[2]?.toLowerCase() !== 'udp') return
    if (fields[7] === 'srflx') (ours ? local : remote).add(fields[4])
    if (ours && fields[7] === 'host' && fields[4].endsWith('.local')) hidden.set(ice.candidate, ice)
    if (stun && ![...local].some((ip) => remote.has(ip))) return
    for (const item of hidden.values()) {
      const parts = item.candidate.split(' ')
      for (const address of lan) {
        parts[4] = address
        signal({ ice: { ...item, candidate: parts.join(' ') } })
      }
    }
    hidden.clear()
  }
  function attach(channel) {
    dc = channel
    dc.binaryType = 'arraybuffer'
    dc.onopen = () => {
      if (!closed) opened()
    }
    dc.onerror = dc.onclose = abort
    dc.onmessage = ({ data }) => {
      if (closed) return
      if (
        !(data instanceof ArrayBuffer) ||
        data.byteLength < 2 ||
        data.byteLength > 16385 ||
        (size += data.byteLength - 1) > 524288 ||
        parts.length >= 32
      )
        return abort()
      const chunk = new Uint8Array(data)
      if (chunk[0] > 1) return abort()
      parts.push(chunk.subarray(1))
      if (chunk[0]) {
        const bytes = new Uint8Array(size)
        let pos = 0
        for (const part of parts) {
          bytes.set(part, pos)
          pos += part.length
        }
        parts = []
        size = 0
        onPacket(bytes)
      }
    }
  }
  pc.oniceconnectionstatechange = () => {
    if (
      pc.iceConnectionState === 'failed' ||
      (pc.iceConnectionState === 'disconnected' && dc?.readyState === 'open')
    )
      abort()
  }
  pc.onicecandidateerror = (e) => {
    if (!closed && e.errorCode === 701) report('candidate', 'STUN unreachable')
  }
  pc.onicecandidate = (e) => {
    if (e.candidate && !closed) {
      const ice = e.candidate.toJSON()
      signal({ ice })
      observe(ice, true)
    }
  }
  async function describe(description) {
    if (closed) return
    // Queue the SDP before the ICE candidates.
    const setting = pc.setLocalDescription(description)
    signal({ sdp: description })
    await setting
  }
  if (host) {
    attach(pc.createDataChannel('dive-p2p'))
    pc.createOffer().then(describe).catch(abort)
  } else
    pc.ondatachannel = (e) => (dc || e.channel.label !== 'dive-p2p' ? abort() : attach(e.channel))
  // Keep ICE operations ordered without blocking an encrypted transport
  // switch if the browser never resolves setRemoteDescription.
  let pending = Promise.resolve()
  async function apply({ sdp, ice }) {
    if (closed) return
    if (ice) {
      observe(ice, false)
      return pc.addIceCandidate(ice)
    }
    if (pc.remoteDescription || sdp.type !== (host ? 'answer' : 'offer')) return abort()
    await pc.setRemoteDescription(sdp)
    if (!host && !closed) await describe(await pc.createAnswer())
  }
  return {
    receive(msg) {
      pending = pending.then(() => apply(msg)).catch(abort)
      return pending
    },
    buffered: () => dc?.bufferedAmount ?? 0,
    send(bytes) {
      if (
        closed ||
        dc?.readyState !== 'open' ||
        dc.bufferedAmount > 1048576 ||
        bytes.length > 524288
      )
        throw Error()
      for (let i = 0; i < bytes.length; i += 16384) {
        const part = bytes.subarray(i, i + 16384)
        const packet = new Uint8Array(part.length + 1)
        packet[0] = Number(i + part.length === bytes.length)
        packet.set(part, 1)
        dc.send(packet)
      }
    },
    close() {
      closed = true
      pc.close()
    },
  }
}

// A fresh peer uses the existing encrypted relay for signaling. The viewer
// initiates retries. Each direction ends its ordered relay stream with a marker.
// Direct packets can outrun that marker, so hold them until it is processed.
export function retryDirect({
  host,
  stun,
  lan,
  control,
  packet,
  switchTo,
  complete,
  disconnected,
  report,
}) {
  let current,
    timer,
    wait = 5000,
    sequence = 0,
    closed = false
  const schedule = () => {
    if (host || closed) return
    timer = setTimeout(() => {
      control({ type: 'upgrade', step: 'start', id: ++sequence })
      begin(sequence)
    }, wait)
    wait = Math.min(wait * 2, 60000)
  }
  function begin(id) {
    const trial = { id, buffer: [], bytes: 0 }
    current = trial
    const valid = () => !closed && current === trial
    const send = (step, data) => control({ type: 'upgrade', id, step, data })
    function fail(reason = 'failed', notify = true) {
      if (!valid()) return
      clearTimeout(timer)
      current = undefined
      trial.peer?.close()
      if (trial.committed) return disconnected()
      report(reason)
      if (notify) send('cancel')
      schedule()
    }
    function commit() {
      if (!valid() || trial.committed || !trial.open || !trial.ready) return
      trial.committed = true
      send(host ? 'ack' : 'commit')
      switchTo(trial.peer)
      clearTimeout(timer)
      timer = setTimeout(() => fail('timeout'), 10000)
      if (host) finish()
    }
    function finish() {
      clearTimeout(timer)
      trial.done = true
      for (const bytes of trial.buffer) packet(bytes)
      trial.buffer = []
      complete()
    }
    trial.receive = ({ step, data }) => {
      if (step === 'cancel') return fail('cancelled', false)
      if (step === 'signal' && !trial.committed) return void trial.peer.receive(data)
      if (!host && step === 'ack' && trial.committed && !trial.done) return finish()
      if (step === (host ? 'commit' : 'ready')) {
        trial.ready = true
        commit()
      }
    }
    timer = setTimeout(() => fail('timeout'), 15000)
    try {
      trial.peer = negotiate(
        host,
        (data) => {
          if (valid() && !trial.committed) send('signal', data)
        },
        (bytes) => {
          if (!valid()) return
          if (trial.done) return packet(bytes)
          if ((trial.bytes += bytes.length) > 2097152 || trial.buffer.length >= 256) return fail()
          trial.buffer.push(bytes)
        },
        () => {
          if (!valid()) return
          trial.open = true
          if (host) send('ready')
          else commit()
        },
        fail,
        stun,
        lan,
        report
      )
    } catch {
      fail('unavailable')
    }
  }
  schedule()
  return {
    receive(msg) {
      if (closed || !Number.isSafeInteger(msg.id)) return
      if (host && msg.step === 'start' && msg.id > sequence && !current) {
        sequence = msg.id
        begin(sequence)
      } else if (current && msg.id === current.id) current.receive(msg)
    },
    close() {
      closed = true
      clearTimeout(timer)
      current?.peer?.close()
      current = undefined
    },
  }
}
