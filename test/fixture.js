// SPDX-License-Identifier: GPL-3.0-only
// Playwright fixture. The service never exposes this module over HTTP.
export function installBridge(mode) {
  window.captures = 0
  window.stopped = 0
  window.clickStatus = mode === 'permission' ? 'permission' : 'ready'
  window.desktops = 0
  window.clicks = []
  window.gestures = []
  window.layout = mode === 'displayOff' ? 'disabled' : mode === 'display' ? 'ready' : 'single'
  window.switches = 0
  window.edits = []
  window.editable = mode === 'typing'
  const image = document.createElement('canvas')
  image.width = 1280
  image.height = mode === 'unlock' ? 640 : 720
  const ctx = image.getContext('2d')
  let n = 0
  window.webkit = {
    messageHandlers: {
      dive: {
        async postMessage({ action, data }) {
          if (action === 'start') {
            window.captures++
            if (mode === 'locked') return 'unavailable'
            return mode === 'denied' ? 'permission' : 'ready'
          }
          if (action === 'stop') window.stopped++
          if (action === 'displayStatus') return window.layout
          if (action === 'singleDisplay') {
            window.switches++
            if (window.layout === 'disabled') throw Error()
            window.layout = data === 'on' ? 'on' : 'ready'
            return window.layout
          }
          if (action === 'clickStatus') return window.clickStatus
          if (action === 'detectInput') {
            if (window.detectionDelay)
              await new Promise((resolve) => setTimeout(resolve, window.detectionDelay))
            const click = window.clicks.find((point) => point.id === Number(data))
            return !!(window.editable && click?.x >= 0.25 && click.x <= 0.75 && click.y < 0.25)
          }
          if (action === 'checkInput') return window.editable
          if (action === 'edit') {
            if (!window.editable) return false
            window.edits.push(JSON.parse(data))
            return true
          }
          if (action === 'desktopsVisible') return !!window.showingDesktops
          if (action === 'missionControl') {
            if (!window.holdDesktops) window.showingDesktops = !window.showingDesktops
            if (window.clickStatus !== 'ready') return window.clickStatus
            window.desktops++
            return 'sent'
          }
          if (action === 'click') {
            if (window.clickStatus !== 'ready') return window.clickStatus
            if (window.syntheticScreenSharing)
              return window.syntheticScreenSharing(JSON.parse(data))
            const point = JSON.parse(data)
            if (point.kind) window.gestures.push(point)
            else window.clicks.push(point)
            return 'sent'
          }
          if (action === 'frame') {
            if (mode === 'slowCapture') await new Promise((resolve) => setTimeout(resolve, 150))
            if (mode === 'static' && !window.moving) n = 0
            ctx.fillStyle = '#16253a'
            ctx.fillRect(0, 0, 1280, 720)
            ctx.fillStyle = '#fd7855'
            ctx.font = '64px sans-serif'
            ctx.fillText('Stream test · ' + ++n, 80, mode === 'typing' ? 255 : 120)
            for (let i = 0; i < 100; i++)
              ctx.fillRect(i * 12 + 30, 620, 8, -150 + Math.sin(n / 6 + i / 10) * 100)
            if (mode === 'typing') {
              ctx.fillStyle = '#fff'
              ctx.fillRect(320, 16, 640, 160)
              ctx.fillStyle = '#16253a'
              ctx.font = '32px sans-serif'
              ctx.fillText('Synthetic text field', 352, 106)
            }
            return image.toDataURL('image/jpeg', 0.8).split(',')[1]
          }
          return false
        },
      },
    },
  }
}
