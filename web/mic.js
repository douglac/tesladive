// SPDX-License-Identifier: GPL-3.0-only
class DiveMicrophone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Int16Array(960)
    this.used = 0
  }
  process(inputs) {
    const mono = inputs[0][0]
    if (!mono) return true
    for (let i = 0; i < mono.length; i++) {
      this.samples[this.used++] = Math.max(-1, Math.min(1, mono[i])) * 32767
      if (this.used === this.samples.length) {
        const block = this.samples.buffer
        this.port.postMessage(block, [block])
        this.samples = new Int16Array(960)
        this.used = 0
      }
    }
    return true
  }
}
registerProcessor('dive-mic', DiveMicrophone)
