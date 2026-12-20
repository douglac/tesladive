// SPDX-License-Identifier: GPL-3.0-only
// The agent and the hub use this close code when only the transport was lost.
// 1000 is a deliberate stop. Never treat an auth or protocol error as a reset.
export const interrupted = 4014
export const transient = (code) =>
  [1001, 1005, 1006, 1011, 1012, 1013, 1014, 1015, interrupted].includes(code)

// Poll the signed-in device list before opening a *new* channel. Only the
// delay is capped. Neither the number of attempts nor the outage duration is.
export function recovery({ lookup, ready, waiting, denied }) {
  let timer,
    pending,
    delay = 500

  function cancel() {
    clearTimeout(timer)
    timer = undefined
    pending?.abort()
    pending = undefined
  }
  function reset() {
    cancel()
    delay = 500
  }
  function start() {
    if (timer !== undefined || pending) return
    timer = setTimeout(probe, delay)
    delay = Math.min(10000, delay * 2)
  }
  async function probe() {
    timer = undefined
    const request = new AbortController()
    pending = request
    const timeout = setTimeout(() => request.abort(), 8000)
    let status
    try {
      status = await lookup(request.signal)
    } catch (error) {
      status = error.message === 'login' ? 'login' : 'network'
    } finally {
      clearTimeout(timeout)
    }
    if (pending !== request) return
    pending = undefined
    if (request.signal.aborted) status = 'network'
    if (status === 'login' || status === 'unlinked') return denied(status)
    if (status === 'online') return ready()
    waiting(status)
    start()
  }
  function wake() {
    if (timer === undefined) return
    clearTimeout(timer)
    probe()
  }
  return { start, wake, cancel, reset }
}
