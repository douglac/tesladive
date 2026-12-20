// SPDX-License-Identifier: GPL-3.0-only
import { setTimeout as delay } from 'node:timers/promises'
import { createConnection } from 'node:net'
import { identity, commitment, establish } from './web/secure.js'

// The viewer speaks RFB using noVNC. Only the Mac opens a socket, always to its
// own Screen Sharing service. No listener, destination or command comes from the web.
export function localScreenSharing() {
  return createConnection({ host: '127.0.0.1', port: 5900 })
}

// noVNC flushes each request separately. Allow display negotiation, screen
// updates, keyboard and pointer input. No power, resizing or clipboard writes.
function loginMessage(bytes) {
  const type = bytes[0]
  if (type === 6) return false // ignore clipboard capability negotiation
  const sizes = {
    0: 20,
    2: 4 + 4 * (bytes[2] * 256 + bytes[3]),
    3: 10,
    4: 8,
    5: bytes[1] & 128 ? 7 : 6,
    150: 10, // continuous updates
    248: 9 + bytes[8], // synchronization fence
    255: 12, // extended keyboard
  }
  if (bytes.length !== sizes[type] || bytes.length > 1024) throw Error()
  return true
}

// Restrict the local handshake to a single Apple sign-in on a shared session.
// TCP messages can be fragmented. A new step requires a reply from the other end.
export function appleSession({ write, deliver, rejected }) {
  let state = 'banner',
    pending = Buffer.alloc(0),
    framebuffer,
    responseSize
  function receive(chunk) {
    if (state === 'desktop') {
      // ServerInit starts with the framebuffer dimensions, in RFB pixels.
      // Retain just these four bytes, even when split across TCP reads.
      if (!framebuffer) {
        pending = Buffer.concat([pending, chunk.subarray(0, 4 - pending.length)])
        if (pending.length === 4) {
          framebuffer = { width: pending.readUInt16BE(0), height: pending.readUInt16BE(2) }
          pending = Buffer.alloc(0)
        }
      }
      return deliver(chunk)
    }
    pending = Buffer.concat([pending, chunk])
    if (pending.length > 8192) throw Error()
    const data = pending
    let size, next
    switch (state) {
      case 'banner':
        size = 12
        if (data.length < size) return
        if (
          !data.equals(Buffer.from('RFB 003.889\n')) &&
          !data.equals(Buffer.from('RFB 003.008\n'))
        )
          throw Error()
        next = 'version'
        break
      case 'methods':
        size = 1 + data[0]
        if (data.length < size) return
        if (!data.subarray(1).includes(30)) throw Error()
        next = 'apple'
        break
      case 'challenge':
        if (data.length < 4) return
        const length = data.readUInt16BE(2)
        if (length < 64 || length > 512) throw Error()
        size = 4 + length * 2
        if (data.length < size) return
        responseSize = 128 + length
        next = 'response'
        break
      case 'result':
        size = 4
        if (data.length < size) return
        if (data.readUInt32BE(0) !== 0) return rejected()
        next = 'shared'
        break
      default:
        throw Error()
    }
    if (data.length !== size) throw Error()
    pending = Buffer.alloc(0)
    state = next
    deliver(next === 'apple' ? Buffer.from([1, 30]) : data)
  }
  function send(bytes) {
    switch (state) {
      case 'version':
        if (!Buffer.from(bytes).equals(Buffer.from('RFB 003.008\n'))) throw Error()
        state = 'methods'
        break
      case 'apple':
        if (bytes.length !== 1 || bytes[0] !== 30) throw Error()
        state = 'challenge'
        break
      case 'response':
        if (bytes.length !== responseSize) throw Error()
        state = 'result'
        break
      case 'shared':
        if (bytes.length !== 1 || bytes[0] !== 1) throw Error()
        state = 'desktop'
        break
      case 'desktop':
        if (!loginMessage(bytes)) return
        break
      default:
        throw Error()
    }
    write(bytes)
  }
  return {
    receive,
    send,
    get shared() {
      return state === 'desktop'
    },
    get size() {
      return framebuffer
    },
  }
}

// Only the local menu can prepare one connection. Before a viewer arrives
// nothing asks for pixels. Keep the ServerInit format, discarding the name.
export function prepareScreen({ helper, openSocket, changed }) {
  const socket = openSocket()
  let state = 'banner',
    header = Buffer.alloc(0)
  const timeout = setTimeout(close, 15000)
  function close(code = 4012) {
    if (state === 'closed' || state === 'used') return
    state = 'closed'
    clearTimeout(timeout)
    socket.destroy()
    if (helper.readyState === 1) helper.close(code)
    changed()
  }
  function receive(bytes) {
    try {
      protocol.receive(bytes)
    } catch {
      close()
    }
  }
  const protocol = appleSession({
    write(bytes) {
      if (!socket.writable || socket.writableLength > 65536) throw Error()
      socket.write(bytes)
    },
    rejected: () => close(4011),
    deliver(data) {
      switch (state) {
        case 'banner':
          state = 'methods'
          return protocol.send(Buffer.from('RFB 003.008\n'))
        case 'methods':
          state = 'challenge'
          return protocol.send(Buffer.of(30))
        case 'challenge':
          state = 'response'
          return helper.send(data)
        case 'result':
          state = 'init'
          return protocol.send(Buffer.of(1))
        case 'init': {
          if (header.length + data.length > 4120) throw Error()
          header = Buffer.concat([header, data])
          if (header.length < 24) return
          const length = header.readUInt32BE(20)
          if (length > 4096 || !protocol.size?.width || !protocol.size.height) throw Error()
          if (header.length < 24 + length) return
          if (header.length !== 24 + length) throw Error()
          const format = Buffer.alloc(24)
          header.copy(format, 0, 0, 20)
          header.fill(0)
          header = format
          state = 'confirm'
          helper.send('ready')
          return
        }
        default:
          // No unsolicited desktop data may be queued for a later viewer.
          throw Error()
      }
    },
  })
  helper.on('message', (bytes, binary) => {
    if (state === 'confirm' && !binary && bytes.toString() === 'confirm') {
      clearTimeout(timeout)
      state = 'ready'
      helper.close(1000)
      return changed()
    }
    if (!binary || state !== 'response') return close()
    state = 'result'
    try {
      protocol.send(bytes)
    } catch {
      close()
    }
  })
  helper.on('close', () => {
    if (state !== 'ready') close()
  })
  socket.on('error', () => socket.destroy())
  const onClose = () => close()
  socket.on('close', onClose)
  socket.on('data', receive)
  return {
    close,
    get ready() {
      return state === 'ready'
    },
    take() {
      if (state !== 'ready' || !socket.readable || !socket.writable) throw Error()
      state = 'used'
      socket.off('data', receive)
      socket.off('close', onClose)
      return { socket, header, size: protocol.size }
    },
  }
}

// macOS can lock the console again as soon as Screen Sharing disconnects.
// Drain the screen locally. The browser's RFB channel is gone. The only
// subsequent writes allowed are bounded pointer gestures from the native app.
function holdLocalSession(socket, size, ended) {
  socket.once('close', ended)
  socket.resume()
  return {
    close() {
      socket.off('close', ended)
      socket.destroy()
    },
    click({ x, y, width, height, kind, dx, dy, endX, endY }) {
      if (!size?.width || !size.height || !socket.writable || socket.writableLength) return false
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n < 1)) return false
      if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 65535))
        return false
      // Retina can scale both axes. Never guess a position on a different desktop.
      if (Math.abs((width * size.height) / (height * size.width) - 1) > 0.01) return false
      const steps = [[0, x, y]]
      if (kind === 'scroll') {
        if (![dx, dy].every((n) => Number.isInteger(n) && Math.abs(n) <= 480) || (!dx && !dy))
          return false
        for (const [delta, positive, negative] of [
          [dy, 8, 16],
          [dx, 32, 64],
        ]) {
          if (!delta) continue
          const ticks = Math.max(1, Math.round(Math.abs(delta) / 48))
          for (let i = 0; i < ticks; i++)
            steps.push([delta > 0 ? positive : negative, x, y], [0, x, y])
        }
      } else {
        steps.push([1, x, y])
        if (kind === 'drag') {
          if (![endX, endY].every((n) => Number.isFinite(n) && n >= 0 && n < 1)) return false
          steps.push([1, endX, endY])
          x = endX
          y = endY
        } else if (kind !== undefined) return false
        steps.push([0, x, y])
      }
      const packet = Buffer.alloc(steps.length * 6)
      for (const [i, [mask, px, py]] of steps.entries()) {
        const offset = i * 6
        packet[offset] = 5
        packet[offset + 1] = mask
        packet.writeUInt16BE(Math.floor(px * size.width), offset + 2)
        packet.writeUInt16BE(Math.floor(py * size.height), offset + 4)
      }
      socket.write(packet)
      return true
    },
  }
}

export function screenLogin({ channel, offer, relay, fail, take }) {
  let keys,
    socket,
    size,
    requested = false,
    closed = false,
    queued = 0
  // Bound the first Retina framebuffer on slow cellular links. A viewer
  // acknowledges every 128 KiB after delivering it to noVNC.
  let outstanding = 0,
    resume,
    nextPacket = 0
  let me = identity()
  me.then(async (pair) => {
    const digest = await commitment(pair.bytes)
    if (!closed) offer(digest)
  }).catch(() => fail('unavailable'))
  function detach() {
    closed = true
    resume?.()
    socket?.off('data', onData)
    socket?.off('close', onClose)
    keys = me = undefined
  }
  function close() {
    detach()
    socket?.destroy()
  }
  function onData(chunk) {
    deliver(chunk)
  }
  function onClose() {
    if (!closed) fail('unavailable')
  }
  function deliver(chunk) {
    socket.pause()
    // Bound buffered data even if macOS supplies an unusually large update.
    output = output
      .then(async () => {
        for (let start = 0; start < chunk.length && !closed; start += 196608) {
          if (outstanding >= 524288)
            await new Promise((resolve) => {
              resume = resolve
            })
          const wait = nextPacket - performance.now()
          if (wait > 0) await delay(Math.ceil(wait))
          if (closed) return
          const packet = chunk.subarray(start, start + 196608)
          const ciphertext = await keys.seal(packet)
          if (closed) return
          outstanding += packet.length
          nextPacket = performance.now() + Math.max(14, packet.length / 4096)
          relay(ciphertext)
        }
        if (!closed) socket.resume()
      })
      .catch(() => fail('unavailable'))
  }
  let input = Promise.resolve(),
    output = Promise.resolve()
  async function receive(data) {
    if (closed) return
    if (!keys) {
      const pair = await me
      const session = await establish(pair, new Uint8Array(data), true, 'login/' + channel)
      if (closed) return
      keys = session
      return relay(pair.bytes)
    }
    const bytes = await keys.open(new Uint8Array(data))
    if (closed) return
    if (!socket) {
      if (bytes.length !== 1 || bytes[0] !== 2) throw Error()
      const connection = take()
      socket = connection.socket
      size = connection.size
      socket.on('data', onData)
      socket.on('close', onClose)
      return deliver(connection.header)
    }
    // A one-byte zero is reserved for flow control. Exclusive sessions
    // are forbidden, so this can never be a valid client-init message.
    if (bytes.length === 1 && bytes[0] === 0) {
      if (outstanding < 131072) throw Error()
      outstanding -= 131072
      if (outstanding < 524288) {
        resume?.()
        resume = undefined
      }
      return
    }
    if (!loginMessage(bytes)) return
    if (!socket.writable || socket.writableLength > 65536) throw Error()
    if (bytes[0] === 3) requested = true
    if (!requested && [4, 5, 255].includes(bytes[0])) throw Error()
    socket.write(bytes)
  }
  return {
    close,
    hold(ended) {
      if (closed || !requested || socket.destroyed || !socket.writable || !socket.readable) return
      detach()
      return holdLocalSession(socket, size, ended)
    },
    push(data) {
      if (data.length > 16384 || ++queued > 64) return fail('unavailable')
      input = input
        .then(() => receive(data))
        .catch(() => fail('unavailable'))
        .finally(() => queued--)
    },
  }
}
