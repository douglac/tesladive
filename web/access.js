// SPDX-License-Identifier: GPL-3.0-only
import { identity, establish } from './secure.js'

const $ = (id) => document.getElementById(id)
export const limitMessage = 'Too many attempts on this Mac. Wait five minutes and try again.'

export async function passwordPacket(key, channel, value) {
  const pair = await identity()
  const peer = Uint8Array.from(atob(key), (c) => c.charCodeAt(0))
  const keys = await establish(pair, peer, false, 'access/' + channel)
  const bytes = new TextEncoder().encode(value)
  try {
    const sealed = await keys.seal(bytes)
    return new Uint8Array([...pair.bytes, ...sealed])
  } finally {
    bytes.fill(0)
  }
}

export function clearPassword() {
  $('accessPassword').value = ''
  $('accessForm').hidden = true
  $('accessForm').onsubmit = null
}

// Only the transport which received this challenge may send the response.
export function passwordStep(data, channel, socket, stage, unlock = false) {
  if (typeof data !== 'string') return false
  const form = $('accessForm')
  if (data === 'accepted') {
    clearPassword()
    if (unlock)
      stage(
        'unlocking',
        'Mac sign-in',
        'Opening Mac sign-in…',
        'Connecting to Screen Sharing.',
        120
      )
    else stage('requested', 'Connecting', 'Connecting to Mac…', 'Waiting for the Mac app.', 15)
    return true
  }
  if (!data.startsWith('{')) return false
  const msg = JSON.parse(data)
  if (msg.type !== 'password' || msg.channel !== channel) throw Error()
  if (msg.retry && !form.hidden) $('hint').textContent = 'Incorrect password. Try again.'
  else
    stage(
      unlock ? 'unlocking' : 'requested',
      'Access required',
      'Enter computer password',
      'Use the Tesla Dive password set on this Mac. Keep your macOS password separate.',
      90
    )
  const input = $('accessPassword')
  const submit = form.querySelector('button')
  form.hidden = input.disabled = submit.disabled = false
  input.value = ''
  input.focus()
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (submit.disabled) return
    input.disabled = submit.disabled = true
    const packet = passwordPacket(msg.key, channel, input.value)
    input.value = ''
    try {
      const bytes = await packet
      if (socket.readyState === WebSocket.OPEN) socket.send(bytes)
    } catch {
      socket.close()
    }
  }
  return true
}
