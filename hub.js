// SPDX-License-Identifier: GPL-3.0-only
import { accounts, validToken } from './accounts.js'
import { random } from './store.js'
import { interrupted } from './web/reconnect.js'

export function hub({
  revocations,
  dir,
  directOnly = false,
  allowRelay = false,
  issuer,
  linkKey,
  clock = Date.now,
  send,
  emails,
}) {
  const computers = new Map(),
    viewers = new Set(),
    stopped = new WeakMap()
  const auth = accounts({
    revocations,
    dir,
    issuer,
    linkKey,
    clock,
    send,
    emails,
    onExpire(login) {
      for (const viewer of viewers) if (viewer.login === login) end(viewer, 4003)
    },
    onRemove(id) {
      const pc = computers.get(id)
      if (pc) disconnect(pc, 4004)
    },
  })

  function end(viewer, code = 1000) {
    if (!viewers.delete(viewer)) return
    const pc = viewer.pc
    if (pc?.viewer === viewer) {
      pc.viewer = null
      if (pc.ws.readyState === 1)
        pc.ws.send(JSON.stringify({ type: 'end', channel: viewer.channel }))
    }
    viewer.ws.close(code)
  }
  function disconnect(pc, code = 1000) {
    if (computers.get(pc.id) !== pc) return
    computers.delete(pc.id)
    if (pc.viewer) end(pc.viewer, code === 4004 ? 4002 : interrupted)
    pc.ws.close(code)
  }
  function list(login) {
    return auth.list(login).map((item) => {
      const pc = computers.get(item.id)
      return { ...item, status: pc?.viewer ? 'busy' : pc?.state || 'offline' }
    })
  }
  function requestChannel(v, previous) {
    v.channel = random()
    v.prefix = Buffer.from(v.channel, 'base64url')
    v.until = clock() + (v.unlock ? 120000 : 15000)
    v.ws.send(
      JSON.stringify({
        type: 'requested',
        channel: v.channel,
        allowRelay: allowRelay || undefined,
        relay: v.relay || undefined,
      })
    )
    v.pc.ws.send(
      JSON.stringify({
        type: v.unlock ? 'unlock' : 'start',
        channel: v.channel,
        previous,
        auto: v.auto || undefined,
        relay: v.relay || undefined,
      })
    )
  }
  function agent(ws, device) {
    const id = device.id
    const old = computers.get(id)
    if (old) disconnect(old, 4001)
    const pc = { id, ws, device, state: 'offline', viewer: null }
    computers.set(id, pc)
    ws.on('close', () => disconnect(pc))
    ws.on('message', (data, binary) => {
      if (computers.get(id) !== pc) return
      const v = pc.viewer
      if (binary) {
        // The prefix keeps frames from a previous session out of the next one.
        if (!v?.paired || !data.subarray(0, 32).equals(v.prefix)) return
        if (directOnly && !v.relay && v.live) return // Discard late ICE after the direct channel opens.
        if (directOnly && !v.relay && data.length > 32768 + 32) return end(v, 4017)
        if (v.ws.readyState !== 1 || v.ws.bufferedAmount > 1048576) return end(v, interrupted)
        return v.ws.send(data.subarray(32))
      }
      if (data.length > 300) return disconnect(pc)
      let m
      try {
        m = JSON.parse(data)
      } catch {
        return disconnect(pc)
      }
      if (
        m?.type === 'state' &&
        ['online', 'locked', 'permission', 'offline', 'unlockable'].includes(m.state)
      ) {
        if (m.name !== undefined) auth.rename(device, m.name)
        // Remote lock-screen login still requires the legacy relay.
        pc.state = directOnly && m.state === 'unlockable' ? 'locked' : m.state
        // Reserve this Mac for the same signed-in WebSocket. Before rotating
        // channels, wait for the viewer to tear down its noVNC instance.
        if (v?.unlock && v.paired && pc.state === 'online' && m.unlocked === v.channel) {
          v.unlock = v.paired = false
          v.switching = true
          v.until = Math.min(v.until, clock() + 10000)
          return v.ws.send('unlocked')
        }
        if (v && pc.state !== (v.unlock ? 'unlockable' : 'online'))
          end(v, pc.state === 'offline' ? interrupted : 4002)
        return
      }
      if (!v || m?.channel !== v.channel) return
      if (m.type === 'stop') {
        if (m.reason === 'accessExpired') return end(v, 4016)
        if (m.reason === 'accessLimit') return end(v, 4015)
        if (m.reason === 'directFailed' && !v.live && !v.relay) return end(v, 4018)
        if (m.reason === 'network') return end(v, interrupted)
        if (!v.unlock) {
          // The Mac may have stopped while the old viewer socket was
          // unreachable. Do not let a lost close frame undo End Session.
          if (v.view) {
            const recent = stopped.get(v.login) || new Set()
            recent.add(v.view)
            if (recent.size > 64) recent.delete(recent.values().next().value)
            stopped.set(v.login, recent)
          }
          return end(v)
        }
        const code = { rejected: 4011, unavailable: 4012, limit: 4013 }
        return end(v, Object.hasOwn(code, m.reason) ? code[m.reason] : 1000)
      }
      if (v.switching) return end(v, 4002)
      if (
        m.type === 'password' &&
        !v.paired &&
        typeof m.key === 'string' &&
        /^[a-zA-Z0-9+/]{87}=$/.test(m.key)
      ) {
        v.password = true
        v.until = v.accessDeadline ??= clock() + 90000
        return v.ws.send(
          JSON.stringify({
            type: 'password',
            channel: v.channel,
            key: m.key,
            retry: m.retry === true,
          })
        )
      }
      if (m.type === 'accepted' && v.password === 'sent') {
        v.password = false
        v.until = clock() + (v.unlock ? 120000 : 15000)
        return v.ws.send('accepted')
      }
      if (v.password) return end(v, 4002)
      if (m.type === 'offer' && ((directOnly && m.p2p !== 1) || (m.relay === true) !== v.relay))
        return end(v, 4017)
      if (
        m.type === 'offer' &&
        !v.paired &&
        typeof m.commit === 'string' &&
        /^[\da-f]{64}$/.test(m.commit)
      ) {
        v.auto = v.auto && m.auto === true
        // A longer negotiation requires support from both endpoints.
        const extended = v.auto && v.wait60 && m.wait60 === true
        if (v.auto) v.ws.send(extended ? 'auto60' : 'auto')
        v.paired = true
        if (!v.unlock) v.until = clock() + (extended ? 80000 : 30000)
        return v.ws.send(m.commit)
      }
      if (m.type === 'live' && v.paired && !v.unlock) {
        if (m.switched === true) {
          if (!v.auto || v.live) return end(v, 4017)
          v.relay = true
        }
        v.live = true
        v.until = Infinity
        return
      }
      end(v)
    })
  }
  function timeout(v) {
    // A Mac login and the one-time VNC handoff have hard security deadlines.
    if (v.password) return end(v, 4016)
    end(v, v.unlock || v.switching ? 4002 : interrupted)
  }
  function view(ws, login) {
    const v = { login, ws, until: clock() + 8000 }
    viewers.add(v)
    ws.on('close', () => end(v))
    ws.on('message', (data, binary) => {
      if (!viewers.has(v)) return
      if (clock() >= login.until) return end(v, 4003)
      if (clock() >= v.until) return timeout(v)
      if (v.pc) {
        const upstream = v.pc.ws
        if (v.password) {
          if (
            v.password !== true ||
            !binary ||
            data.length < 94 ||
            data.length > 606 ||
            upstream.readyState !== 1
          )
            return end(v, 4002)
          v.password = 'sent'
          return upstream.send(data)
        }
        if (v.switching) {
          // Frames already in flight can only be discarded, never redirected
          // to the new stream. The acknowledgment separates the two protocols.
          if (binary) return
          if (
            data.length !== 6 ||
            data.toString() !== 'stream' ||
            v.pc.state !== 'online' ||
            upstream.readyState !== 1
          )
            return end(v, 4002)
          v.switching = false
          return requestChannel(v, v.channel)
        }
        if (!v.paired || !binary) return end(v)
        if (directOnly && !v.relay && v.live) return
        if (directOnly && !v.relay && data.length > 32768) return end(v, 4017)
        if (upstream.readyState !== 1 || upstream.bufferedAmount > 1048576)
          return end(v, interrupted)
        return upstream.send(data)
      }
      if (binary || data.length > 192) return end(v, 4003)
      let id
      try {
        const request = JSON.parse(data)
        id = request?.id
        v.wait60 = request?.wait60 === true
        v.unlock = request?.unlock === true
        v.relay = request?.relay === true
        v.auto = allowRelay && request?.auto === true && request.p2p === 1 && !v.unlock && !v.relay
        if (v.relay && (!allowRelay || v.unlock || request.p2p !== 1)) return end(v, 4017)
        if (directOnly && (v.unlock || request?.p2p !== 1)) return end(v, 4017)
        v.view = request?.view
        if (typeof request?.browser === 'string' && request.browser.length === 36)
          v.browser = request.browser
      } catch {
        return end(v, 4003)
      }
      if (!validToken(id) || !auth.owned(login, id)) return end(v, 4002)
      if (v.view !== undefined) {
        if (typeof v.view !== 'string' || !/^[a-z0-9]{16}$/.test(v.view)) return end(v, 4003)
        if (stopped.get(login)?.has(v.view)) return end(v, 4005)
      }
      const pc = computers.get(id)
      if (!pc || pc.state === 'offline' || pc.ws.readyState !== 1) return end(v, interrupted)
      if (pc.state !== (v.unlock ? 'unlockable' : 'online')) return end(v, 4002)
      if (pc.viewer) return end(v, 4001)
      pc.viewer = v
      v.pc = pc
      requestChannel(v)
    })
  }
  function tick() {
    auth.clean()
    for (const pc of computers.values()) {
      if (pc.ws.readyState !== 1) continue
      const secret = auth.renew(pc.device)
      if (secret) pc.ws.send(JSON.stringify({ type: 'renew', secret }))
    }
    for (const v of viewers) if (clock() >= v.until) timeout(v)
  }
  function vehicleViewer(device) {
    const viewer = computers.get(device.id)?.viewer
    if (
      viewer?.live &&
      viewer.login.owner === device.owner &&
      viewer.login.until > clock() &&
      viewer.ws.readyState === 1 &&
      viewer.pc.ws.readyState === 1
    )
      return viewer
  }
  function vehicleSession(login, channel) {
    for (const v of viewers)
      if (v.login === login && v.channel === channel && v.pc && vehicleViewer(v.pc.device) === v)
        return v
  }
  return { auth, agent, view, list, tick, vehicleViewer, vehicleSession }
}
