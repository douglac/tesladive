// SPDX-License-Identifier: GPL-3.0-only
// Mono PCM at 24 kHz, little-endian Int16. Capture starts when the viewer taps the mic.
const rate = 24000
export function sound({ send, control, active }) {
  const mic = document.getElementById('mic')
  const speaker = document.getElementById('speaker')
  const note = document.getElementById('soundStatus')
  const playing = new Set()
  let ctx,
    muted = true,
    cursor = 0,
    stream,
    source,
    processor,
    generation = 0,
    armed = false,
    worklet,
    timeout
  let notice
  function status(message) {
    clearTimeout(notice)
    note.textContent = message
    note.hidden = !message
    if (message)
      notice = setTimeout(() => {
        note.hidden = true
      }, 5000)
  }
  function label(button, value) {
    button.title = value
    button.querySelector('span').textContent = value
  }
  async function audio() {
    if (!ctx) ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' })
    if (ctx.state !== 'running') await ctx.resume()
    return ctx
  }
  function updateSpeaker() {
    label(speaker, muted ? 'Unmute audio' : 'Mute audio')
    speaker.setAttribute('aria-pressed', String(!muted))
  }
  async function unmute() {
    try {
      await audio()
      muted = false
    } catch {
      muted = true
    }
    updateSpeaker()
  }
  speaker.onclick = () => {
    if (muted) return unmute()
    muted = true
    updateSpeaker()
    if (!stream && !armed) ctx?.suspend().catch(() => {})
  }
  function stopMic(message = '') {
    const running = armed
    generation++
    clearTimeout(timeout)
    armed = false
    stream?.getTracks().forEach((t) => t.stop())
    processor?.disconnect()
    source?.disconnect()
    source = processor = stream = undefined
    if (running && active()) control({ type: 'mute' })
    label(mic, 'Talk to Skydive')
    mic.setAttribute('aria-pressed', 'false')
    status(message)
  }
  function transmit(block, turn) {
    if (!active() || !armed || turn !== generation) return
    const packet = new Uint8Array(1 + block.byteLength)
    packet[0] = 3
    packet.set(new Uint8Array(block), 1)
    send(packet)
  }
  async function startMic() {
    if (!active()) return
    const turn = ++generation
    armed = true
    label(mic, 'Cancel voice')
    mic.setAttribute('aria-pressed', 'true')
    status('Allow microphone access in your browser to send your voice to the Mac.')
    if (!navigator.mediaDevices?.getUserMedia)
      return stopMic('The microphone is unavailable in this browser. Use chat instead.')
    try {
      const context = audio().catch(() => null)
      const capture = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })
      if (turn !== generation || !active()) return capture.getTracks().forEach((t) => t.stop())
      stream = capture
      const ac = await context
      if (turn !== generation) return
      stream.getAudioTracks()[0].onended = () => {
        if (turn === generation) stopMic('The microphone was disconnected.')
      }
      if (ac?.sampleRate !== rate) throw Error()
      source = ac.createMediaStreamSource(stream)
      if (ac.audioWorklet && window.AudioWorkletNode) {
        worklet ||= ac.audioWorklet.addModule('/mic.js')
        await worklet
        if (turn !== generation) return
        processor = new AudioWorkletNode(ac, 'dive-mic')
        processor.port.onmessage = (event) => transmit(event.data, turn)
      } else {
        processor = ac.createScriptProcessor(1024, 1, 1)
        processor.onaudioprocess = (e) => {
          const samples = e.inputBuffer.getChannelData(0)
          transmit(
            Int16Array.from(samples, (x) => Math.max(-1, Math.min(1, x)) * 32767).buffer,
            turn
          )
        }
      }
      status('Connecting to the Mac’s virtual microphone…')
      control({ type: 'voice', turn })
      timeout = setTimeout(() => stopMic('The Mac did not respond to the audio request.'), 8000)
    } catch {
      if (turn === generation)
        stopMic('Unable to use the microphone. Check your browser permissions or use chat.')
    }
  }
  mic.onclick = () => (armed ? stopMic() : startMic())
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && armed) stopMic('Microphone muted when you left the page.')
  })
  function interrupt() {
    stopMic()
    for (const node of playing) node.stop()
    playing.clear()
    cursor = 0
  }
  return {
    unlock: unmute,
    interrupt,
    ready(msg) {
      if (msg.turn !== generation || !armed) return
      clearTimeout(timeout)
      if (!msg.ok)
        return stopMic(
          'On your Mac, select Dive → Set Up Skydive Voice, then open Skydive and turn on its microphone.'
        )
      source.connect(processor)
      processor.connect(ctx.destination)
      label(mic, 'Mute microphone')
      status('Sending audio to BlackHole 2ch. Other apps using this input can hear you too.')
    },
    stopMic,
    play(bytes) {
      if (muted || ctx?.state !== 'running' || !active()) return
      if (cursor > ctx.currentTime + 0.35) return
      const samples = new Int16Array(bytes.slice(1).buffer)
      const buffer = ctx.createBuffer(1, samples.length, rate)
      const floats = buffer.getChannelData(0)
      for (let i = 0; i < samples.length; i++) floats[i] = samples[i] / 32768
      const node = ctx.createBufferSource()
      node.buffer = buffer
      node.connect(ctx.destination)
      if (cursor < ctx.currentTime) cursor = ctx.currentTime + 0.065
      node.start(cursor)
      playing.add(node)
      node.onended = () => playing.delete(node)
      cursor += buffer.duration
    },
    close() {
      interrupt()
      ctx?.close().catch(() => {})
      ctx = undefined
    },
  }
}
