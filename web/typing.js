// SPDX-License-Identifier: GPL-3.0-only

// Focus detection may finish after a newer click. Never reopen an old target.
// The Mac owns the field identity. Only a click ID and a boolean cross the wire.
export function typingHost(native, send) {
  let wanted = 0,
    open = false
  function dismiss(id = wanted, notify = false) {
    if (!wanted || id !== wanted) return
    wanted = 0
    open = false
    native('dismissInput', String(id)).catch(() => {})
    if (notify) send({ type: 'field', id, open: false })
  }
  async function detect(id) {
    wanted = id
    const found = await native('detectInput', String(id)).catch(() => false)
    if (wanted !== id) return
    if (!found) return dismiss(id)
    open = true
    send({ type: 'field', id, open: true })
  }
  async function check() {
    const id = wanted
    if (open && !(await native('checkInput', String(id)).catch(() => false))) dismiss(id, true)
  }
  async function edit({ id, op, text }, recent) {
    if (!open || id !== wanted) return
    if (!recent || !validEdit(op, text)) return dismiss(id, true)
    const ok = await native('edit', JSON.stringify({ id, op, text })).catch(() => false)
    if (!ok) dismiss(id, true)
  }
  return { dismiss, detect, check, edit }
}

function validEdit(op, text) {
  if (op === 'backspace' || op === 'enter') return text === undefined
  return (
    op === 'insert' &&
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= 128 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)
  )
}

export function viewerKeyboard(send, active, frame) {
  const $ = (id) => document.getElementById(id)
  const bar = $('typeBar')
  const input = $('macText')
  const viewport = window.visualViewport
  const keys = touchKeys($('touchKeys'), (text) => edit('insert', text))
  let wanted = 0,
    deadline,
    composing = false,
    compositionTimer

  function fit() {
    if (bar.hidden) return
    keys.measure()
    if (!viewport) return
    $('live').style.top = Math.round(viewport.offsetTop) + 'px'
    $('live').style.height = Math.round(viewport.height) + 'px'
  }
  function close(notify = true) {
    const id = wanted
    wanted = 0
    if (bar.hidden) return
    keys.hide()
    clearTimeout(compositionTimer)
    composing = false
    input.value = ''
    input.blur()
    bar.hidden = true
    document.body.classList.remove('typing')
    viewport?.removeEventListener('resize', fit)
    viewport?.removeEventListener('scroll', fit)
    navigator.virtualKeyboard?.removeEventListener?.('geometrychange', fit)
    $('live').style.removeProperty('height')
    $('live').style.removeProperty('top')
    if (notify && active()) send({ type: 'dismissInput', id })
  }
  function prepare(id) {
    close()
    wanted = id
    deadline = performance.now() + 2500
  }
  function focus() {
    input.focus({ preventScroll: true })
    // Chromium can explicitly request the OS keyboard. Browsers requiring
    // a fresh gesture still have a visible, directly tappable text field.
    try {
      navigator.virtualKeyboard?.show()
    } catch {}
  }
  function field(id, open) {
    if (!wanted || id !== wanted) return
    if (!open) return close(false)
    if (
      !active() ||
      document.hidden ||
      !$('chat').hidden ||
      performance.now() > deadline ||
      $('pointer').getAttribute('aria-pressed') !== 'true'
    )
      return close()
    bar.hidden = false
    document.body.classList.add('typing')
    keys.wait()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    navigator.virtualKeyboard?.addEventListener?.('geometrychange', fit)
    fit()
    focus()
  }
  function edit(op, text) {
    if (!wanted || bar.hidden || !active() || document.hidden) return
    if (!validEdit(op, text)) return
    send({ type: 'edit', id: wanted, frame: frame(), op, text })
  }
  function commit() {
    const text = input.value
    input.value = ''
    if (text) edit('insert', text)
  }
  input.oncompositionstart = () => {
    keys.hide()
    composing = true
  }
  input.oncompositionend = () => {
    composing = false
    // Some IMEs dispatch the final input before compositionend, some after.
    compositionTimer = setTimeout(commit, 0)
  }
  input.oninput = (event) => {
    keys.hide()
    if (!event.isComposing && !composing) commit()
  }
  input.onbeforeinput = (event) => {
    if (event.isComposing || composing) return
    if (event.inputType === 'deleteContentBackward') {
      event.preventDefault()
      edit('backspace')
    }
  }
  input.onkeydown = (event) => {
    keys.hide()
    if (event.isComposing || composing) return
    if (event.key === 'Escape') return close()
    if (event.key !== 'Backspace' && event.key !== 'Enter') return
    event.preventDefault()
    if (!event.metaKey && !event.ctrlKey && !event.altKey)
      edit(event.key === 'Backspace' ? 'backspace' : 'enter')
  }
  bar.onsubmit = (event) => {
    event.preventDefault()
    if (!composing) edit('enter')
  }
  $('textErase').onclick = () => {
    if (!composing) edit('backspace')
    if ($('touchKeys').hidden) focus()
  }
  $('textClose').onclick = () => close()
  bar.onmousedown = (event) => {
    if (event.target.closest('button')) event.preventDefault()
  }
  // Invalidate late focus replies without moving the toolbar under a finger.
  document.addEventListener('pointerdown', () => {
    if (bar.hidden) wanted = 0
  })
  $('dock').addEventListener('click', () => close())
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) close()
  })
  window.addEventListener('blur', () => close())
  return { prepare, field, close }
}

// A remote focus reply arrives after the tap. Some touch browsers will focus
// the input but decline to open their keyboard outside the original gesture.
// Give the native keyboard time to animate before offering touch keys.
function touchKeys(panel, insert) {
  const height = () => window.visualViewport?.height ?? innerHeight
  let original, width, timer, symbols, shift
  function baseline() {
    original = height()
    width = innerWidth
  }
  function hide() {
    clearTimeout(timer)
    panel.hidden = true
    document.body.classList.remove('touch-keys')
  }
  function measure() {
    // Rotation changes both axes, unlike a keyboard sliding up from below.
    if (Math.abs(width - innerWidth) > 24) baseline()
    if (height() < original - 60 || navigator.virtualKeyboard?.boundingRect?.height > 0) hide()
  }
  function render() {
    const letters = symbols
      ? ['1234567890', '@#$%&*()-+', '/:;!?_="\'']
      : ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']
    const rows = letters.map((row) => Array.from(shift ? row.toUpperCase() : row))
    if (!symbols) rows[2].unshift('Shift')
    rows.push([symbols ? 'ABC' : '123', ',', 'Space', '.'])
    panel.replaceChildren()
    for (const row of rows) {
      const line = document.createElement('div')
      for (const label of row) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = label
        if (label === 'Shift') button.setAttribute('aria-pressed', String(shift))
        if (label === 'Space') button.className = 'space'
        line.append(button)
      }
      panel.append(line)
    }
  }
  panel.onmousedown = (event) => event.preventDefault()
  panel.onclick = (event) => {
    const button = event.target.closest('button')
    if (!button || panel.hidden) return
    const key = button.textContent
    if (key === 'Shift') shift = !shift
    else if (key === 'ABC' || key === '123') {
      symbols = !symbols
      shift = false
    } else {
      insert(key === 'Space' ? ' ' : key)
      if (!shift) return
      shift = false
    }
    render()
  }
  function wait() {
    hide()
    if (!navigator.maxTouchPoints && !matchMedia('(pointer: coarse)').matches) return
    baseline()
    timer = setTimeout(() => {
      shift = symbols = false
      render()
      panel.hidden = false
      document.body.classList.add('touch-keys')
      measure()
    }, 750)
  }
  return { wait, hide, measure }
}
