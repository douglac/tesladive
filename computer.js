// SPDX-License-Identifier: GPL-3.0-only
import { networkInterfaces } from 'node:os'
import { prepareScreen, screenLogin } from './screen-login.js'
import { WebSocket } from 'ws'
import { linkStore, random } from './store.js'
import { validLink } from './link-key.js'
import { Failure, reject, validToken } from './accounts.js'
import { transient } from './web/reconnect.js'
import { computerPassword } from './computer-password.js'

// The Mac connects to the hub. The browser never receives the device key.
export function computer({
  dir,
  clock = Date.now,
  issuer,
  binding = issuer,
  site,
  deviceName,
  openScreenSharing,
}) {
  const password = computerPassword(dir, clock)
  const saved = linkStore(dir, binding)
  let label
  let attempts = []
  let uplink,
    reconnect,
    active,
    stopped = false,
    linking = false,
    retry = 500
  let availability = 'offline',
    allowPreparation = false,
    prepared,
    clicksAllowed = false,
    lastPoll = 0,
    lastSent
  const bound = () => saved.get()
  const authHeaders = (secret) => ({ Authorization: 'Bearer ' + secret })
  const send = (msg) => {
    if (uplink?.readyState === 1) uplink.send(JSON.stringify(msg))
  }
  function end(notify = true, reason) {
    const old = active
    active = null
    if (!old) return
    old.login?.close()
    old.held?.close()
    if (notify) send({ type: 'stop', channel: old.channel, reason })
    old.ws?.terminate()
    if (availability === 'unlockable' && !prepared?.ready) change('locked')
  }
  function publish(unlocked) {
    if (uplink?.readyState !== 1 || lastSent === availability) return
    send({ type: 'state', state: availability, unlocked, name: lastSent ? undefined : label })
    lastSent = availability
  }
  function change(value) {
    availability = value
    if (active?.status === 'checking') {
      if (active.availability === value) return publish()
      end()
    }
    if (active?.login) {
      if (value === 'unlockable') return publish()
      // Only a shared Apple session plus a native unlock may start the
      // handoff. Disable the login channel before publishing availability.
      const entry = active
      if (value === 'online' && clock() < entry.until) {
        entry.held = entry.login.hold(() => {
          if (active === entry) end()
        })
        if (entry.held) {
          entry.login = undefined
          entry.until = Math.min(entry.until, clock() + 10000)
          return publish(entry.channel)
        }
      }
      end(true, value === 'offline' ? 'network' : 'unavailable')
    } else if (value !== 'online') end(true, value === 'offline' ? 'network' : undefined)
    publish()
  }
  function cancelPreparation() {
    const previous = prepared
    prepared = undefined
    previous?.close()
    if (availability === 'unlockable' && !active?.login) change('locked')
  }
  function prepare(helper) {
    if (
      !allowPreparation ||
      !bound() ||
      !openScreenSharing ||
      active ||
      prepared ||
      availability !== 'online' ||
      clock() - lastPoll >= 3000
    )
      return helper.close(4012)
    const item = prepareScreen({
      helper,
      openSocket: openScreenSharing,
      changed() {
        if (prepared === item && !item.ready) cancelPreparation()
      },
    })
    prepared = item
  }
  function poll(value, clicks = false, allow = false) {
    if (!['online', 'locked', 'permission', 'unlockable'].includes(value)) return
    allowPreparation = allow === true
    if (!allowPreparation && (active?.held || active?.login)) end()
    if (!allowPreparation || value === 'permission' || (value !== 'online' && !prepared?.ready))
      cancelPreparation()
    if (value === 'unlockable' && (!allowPreparation || !(prepared?.ready || active?.login)))
      value = 'locked'
    clicksAllowed = clicks === true
    lastPoll = clock()
    change(value)
  }
  function beginLogin(channel) {
    const now = clock()
    attempts = attempts.filter((time) => time > now - 300000)
    if (attempts.length >= 3) return send({ type: 'stop', channel, reason: 'limit' })
    attempts.push(now)
    const entry = { channel, status: 'unlocking', until: now + 120000 }
    const prefix = Buffer.from(channel, 'base64url')
    active = entry
    entry.login = screenLogin({
      channel,
      take() {
        const connection = prepared.take()
        prepared = undefined
        return connection
      },
      offer(commit) {
        if (active === entry && entry.login) send({ type: 'offer', channel, commit })
      },
      relay(bytes) {
        if (active !== entry || !entry.login) return
        if (uplink?.readyState !== 1 || uplink.bufferedAmount > 1048576) return end(true, 'network')
        uplink.send(Buffer.concat([prefix, bytes]))
      },
      fail(reason) {
        if (active === entry && entry.login) end(true, reason)
      },
    })
  }
  async function challenge(entry, retry = false) {
    try {
      if (password.limited) return end(true, 'accessLimit')
      const key = await password.challenge(entry)
      if (active !== entry) return
      entry.waiting = true
      send({ type: 'password', channel: entry.channel, key, retry })
    } catch {
      if (active === entry) end()
    }
  }
  async function answer(entry, data) {
    if (!entry.waiting || data.length < 94 || data.length > 606) return end()
    entry.waiting = false
    try {
      const allowed = await password.answer(entry, data)
      if (active !== entry) return
      if (clock() >= entry.until) return end(true, 'accessExpired')
      if (availability !== entry.availability) return end()
      if (!allowed) return challenge(entry, true)
      active = null
      send({ type: 'accepted', channel: entry.channel })
      begin(entry.message)
    } catch {
      if (active === entry) end()
    }
  }
  function control(data, binary) {
    if (binary) {
      if (active?.status === 'checking') return answer(active, data)
      if (active?.login) return active.login.push(data)
      // Packets in flight when the Mac unlocked still belong to noVNC.
      if (active?.status === 'unlocking') return
      const ws = active?.ws
      if (!ws || ws.readyState !== 1 || ws.bufferedAmount > 1048576) return end(true, 'network')
      return ws.send(data)
    }
    let msg
    try {
      msg = JSON.parse(data)
    } catch {
      return uplink.terminate()
    }
    if (msg?.type === 'renew' && validLink(msg.secret) && bound()) {
      try {
        saved.set(msg.secret)
      } catch {
        uplink.terminate()
      }
      return
    }
    if (!validToken(msg?.channel)) return uplink.terminate()
    if (msg.type === 'end') {
      if (active?.channel === msg.channel) end(false)
      return
    }
    if (password.blocked || active?.status === 'checking')
      return send({ type: 'stop', channel: msg.channel })
    // Only the existing authenticated login can take the checked handoff below.
    if (password.enabled && !(msg.type === 'start' && msg.previous !== undefined)) {
      const expected = msg.type === 'unlock' ? 'unlockable' : 'online'
      if (active || availability !== expected || !['unlock', 'start'].includes(msg.type))
        return send({ type: 'stop', channel: msg.channel })
      active = {
        status: 'checking',
        availability,
        channel: msg.channel,
        message: msg,
        until: clock() + 90000,
      }
      return challenge(active)
    }
    begin(msg)
  }
  function begin(msg) {
    if (msg.type === 'unlock') {
      if (availability === 'unlockable' && prepared?.ready && !active && clock() - lastPoll < 3000)
        return beginLogin(msg.channel)
      return send({ type: 'stop', channel: msg.channel, reason: 'unavailable' })
    }
    if (msg.type !== 'start' || availability !== 'online')
      return send({ type: 'stop', channel: msg.channel })
    if (prepared && !prepared.ready) return send({ type: 'stop', channel: msg.channel })
    if (msg.previous !== undefined) {
      if (
        !active?.held ||
        active.status !== 'unlocking' ||
        msg.previous !== active.channel ||
        msg.channel === active.channel ||
        clock() >= active.until ||
        clock() - lastPoll >= 3000
      )
        return send({ type: 'stop', channel: msg.channel })
    } else if (active) return send({ type: 'stop', channel: msg.channel })
    active ??= {}
    Object.assign(active, {
      channel: msg.channel,
      token: random(),
      relay: msg.relay === true,
      auto: msg.auto === true,
      status: 'requested',
      until: clock() + 15000,
    })
  }
  function connect() {
    const entry = bound()
    if (stopped || !entry || uplink) return
    clearTimeout(reconnect)
    const socket = new WebSocket(issuer.replace(/^http/, 'ws') + '/agent', {
      headers: authHeaders(entry),
      handshakeTimeout: 10000,
      maxPayload: 524320,
      perMessageDeflate: false,
    })
    uplink = socket
    let last = clock()
    const watch = setInterval(() => {
      if (clock() - last > 35000) socket.terminate()
    }, 10000)
    socket.on('ping', () => {
      last = clock()
    })
    socket.on('error', () => {})
    socket.on('open', () => {
      if (socket !== uplink) return socket.terminate()
      last = clock()
      lastSent = undefined
      retry = 500
      publish()
    })
    socket.on('message', (data, binary) => {
      if (socket === uplink) {
        last = clock()
        control(data, binary)
      }
    })
    socket.on('close', (code) => {
      clearInterval(watch)
      if (socket !== uplink) return
      uplink = null
      end(false)
      if (code === 4004) {
        cancelPreparation()
        label = undefined
        saved.set(null)
      }
      if (!stopped && bound()) {
        reconnect = setTimeout(connect, retry)
        retry = Math.min(30000, retry * 2)
      }
    })
  }
  async function post(path, body, secret) {
    let res
    try {
      res = await fetch(issuer + path, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          'Content-Type': 'application/json',
          'X-Dive': 'agent',
          ...(secret && authHeaders(secret)),
        },
        body: JSON.stringify(body),
      })
    } catch {
      reject(503, 'unreachable')
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Failure(res.status, data.error || 'unreachable')
    return data
  }
  async function link({ grant, name }) {
    if (linking || saved.linked) reject(409, 'linked')
    linking = true
    try {
      const entry = await post('/agent/link', { grant, name })
      if (!validToken(entry.id) || !validLink(entry.secret)) reject(503, 'unreachable')
      saved.set(entry.secret)
      label = name.trim()
      connect()
      return { ok: true }
    } finally {
      linking = false
    }
  }
  async function unlink() {
    const entry = saved.get()
    if (!saved.linked) return
    end()
    cancelPreparation()
    saved.set(null)
    label = undefined
    clearTimeout(reconnect)
    const old = uplink
    uplink = null
    old?.terminate()
    if (entry) {
      // Removing the local key prevents reconnection even when offline.
      try {
        await post('/agent/remove', {}, entry)
      } catch {}
    }
  }
  function info() {
    return {
      site: site(),
      availability,
      status: active?.status || 'offline',
      prepared: prepared?.ready === true,
      viaLogin: !!active?.held,
      name: label || deviceName || 'My Mac',
      connected: uplink?.readyState === 1,
      linked: saved.linked,
      differentServer: saved.linked && !bound(),
    }
  }
  function capture() {
    if (active?.status !== 'requested' || !active.token || availability !== 'online')
      reject(409, 'offline')
    const lan = Object.entries(networkInterfaces())
      .filter(([name]) => /^en[0-9]+$/.test(name))
      .flatMap(([, list]) => list)
      .filter(
        (i) =>
          i.family === 'IPv4' &&
          !i.internal &&
          /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(i.address)
      )
      .map((i) => i.address)
      .slice(0, 4)
    return {
      token: active.token,
      channel: active.channel,
      relay: active.relay,
      auto: active.auto,
      lan,
    }
  }
  function click(point) {
    const now = clock()
    if (
      !clicksAllowed ||
      !active?.held ||
      active.status !== 'live' ||
      availability !== 'online' ||
      now - lastPoll >= 3000 ||
      point.channel !== active.channel ||
      !Number.isSafeInteger(point.id) ||
      point.id <= (active.clickId || 0) ||
      (point.kind === 'scroll'
        ? now - (active.lastScroll ?? -Infinity) < 25
        : now - (active.lastClick ?? -Infinity) < 100) ||
      !active.held.click(point)
    )
      reject(409, 'unavailable')
    active.clickId = point.id
    if (point.kind === 'scroll') active.lastScroll = now
    else active.lastClick = now
    return { ok: true }
  }
  function host(ws) {
    const request = active
    if (request?.status !== 'requested' || request.ws || availability !== 'online')
      return ws.close(4003)
    const timer = setTimeout(() => ws.terminate(), 5000)
    ws.on('close', (code) => {
      clearTimeout(timer)
      if (active === request && request.ws === ws)
        end(true, code === 4018 ? 'directFailed' : transient(code) ? 'network' : undefined)
    })
    ws.on('message', (data, binary) => {
      if (request !== active || uplink?.readyState !== 1) return ws.terminate()
      const channel = request.channel
      if (!request.ws) {
        let hello
        if (binary || data.length > 200) return ws.terminate()
        try {
          hello = JSON.parse(data)
        } catch {
          return ws.terminate()
        }
        if (
          !request.token ||
          hello?.token !== request.token ||
          typeof hello.commit !== 'string' ||
          !/^[a-f0-9]{64}$/.test(hello.commit)
        )
          return ws.terminate()
        clearTimeout(timer)
        request.token = null
        request.ws = ws
        request.status = 'pairing'
        request.until = clock() + (request.auto && hello.wait60 === true ? 80000 : 30000)
        request.prefix = Buffer.from(channel, 'base64url')
        send({
          type: 'offer',
          channel,
          commit: hello.commit,
          p2p: hello.p2p,
          relay: hello.relay === true || undefined,
          auto: (request.auto && hello.auto === true) || undefined,
          wait60: (request.auto && hello.wait60 === true) || undefined,
        })
        return ws.send('joined')
      }
      if (request.ws !== ws) return ws.terminate()
      const switched = !binary && request.auto && data.toString() === 'liveRelay'
      if (!binary && (switched || data.toString() === 'live') && request.status === 'pairing') {
        request.status = 'live'
        request.until = Infinity
        return send({ type: 'live', channel, switched: switched || undefined })
      }
      if (!binary) return end()
      if (uplink.bufferedAmount > 1048576) return end(true, 'network')
      uplink.send(Buffer.concat([request.prefix, data]))
    })
  }
  return {
    connect,
    info,
    settings: (body) => password.settings(body, !!active),
    capture,
    click,
    host,
    prepare,
    cancelPreparation,
    poll,
    link,
    unlink,
    stop: () => end(),
    tick() {
      if (active?.status === 'checking' && clock() >= active.until) end(true, 'accessExpired')
      if (attempts.length && attempts[0] <= clock() - 300000)
        attempts = attempts.filter((time) => time > clock() - 300000)
      // The login deadline is final even when the last menu poll also
      // expires on this tick. An interrupted stream can pair again.
      if (active && clock() >= active.until)
        end(true, active.status === 'unlocking' ? undefined : 'network')
      if (
        availability !== 'offline' &&
        clock() - lastPoll > (active?.login || active?.held || prepared ? 3000 : 8000)
      ) {
        cancelPreparation()
        change('offline')
      }
    },
    close() {
      stopped = true
      clearTimeout(reconnect)
      end()
      cancelPreparation()
      uplink?.terminate()
    },
  }
}
