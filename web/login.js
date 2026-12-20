// SPDX-License-Identifier: GPL-3.0-only
const $ = (id) => document.getElementById(id)
const { hub, local } = document.documentElement.dataset
// Read the routing marker before the viewer clears URL fragments.
// Pin both directions to one known opener. Private deployments keep their own origin.
const approvalOrigin =
  hub === 'https://dive.stateroom.build' && location.hash === '#tesladive'
    ? 'https://tesladive.ai'
    : hub
const hints = {
  email: 'Check your email address.',
  code: 'This code is invalid or expired. Use the latest code or request a new one.',
  limit: 'Too many attempts. Wait a few minutes and try again.',
  mail: 'Email delivery is not configured on this server.',
  delivery: 'We couldn’t send the code. Wait a minute and try again.',
  login: 'Your session expired. Sign in again.',
  device: 'This computer is no longer linked.',
  linked: 'This Mac is already linked. Use the Dive menu to unlink it.',
  name: 'Choose a name with up to 60 characters.',
  duplicate: 'You already have a computer with that name. Choose another one.',
  full: 'Unlink a computer before adding another one.',
  unreachable: 'Unable to reach the server. Check your connection and try again.',
}
function notice(message = '') {
  $('notice').textContent = message
  $('notice').hidden = !message
}
function show(id, title, hint) {
  for (const section of ['login', 'verify', 'dashboard', 'enrollment'])
    $(section).hidden = section !== id
  $('heading').textContent = title
  $('hint').textContent = hint
  notice()
}
export async function api(path, body = {}, privateAction = false, signal) {
  const response = await fetch(path, {
    signal,
    method: 'POST',
    // WebKit otherwise sends Origin: null under the site's no-referrer policy.
    referrerPolicy: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Dive': privateAction ? 'local' : 'account' },
    body: JSON.stringify(body),
  })
  const value = await response.json()
  if (!response.ok) throw Error(value.error || 'unreachable')
  return value
}
function message(error) {
  return hints[error.message] || hints.unreachable
}

export async function linkComputer() {
  document.title = 'Link Mac · Tesla Dive'
  $('state').textContent = 'On this Mac'
  show(null, 'Link this Mac', 'Open your account page to link this computer.')
  if (!window.opener) return
  const source = window.opener
  const state = await api('/state', {}, true)
  if (state.linked) {
    show(null, 'Mac already linked', hints.linked)
    return source.postMessage({ type: 'linked' }, approvalOrigin)
  }
  $('computerName').value = state.name
  let email,
    waiting = false
  const notify = (type) => source.postMessage({ type }, approvalOrigin)
  window.addEventListener('message', async (e) => {
    if (e.origin !== approvalOrigin || e.source !== source) return
    const m = e.data
    if (m?.type === 'account') {
      email = m.email
      show('enrollment', 'Link this Mac', 'Signed in as ' + email)
    }
    if (!waiting || m?.type !== 'grant') return
    waiting = false
    try {
      if (!m.grant || m.email !== email) throw Error('login')
      await api('/attach', { name: $('computerName').value, grant: m.grant }, true)
      show(null, 'Computer linked', 'You can return to your account.')
      notify('complete')
      window.close()
    } catch (err) {
      notice(message(err))
    } finally {
      $('enrollment').querySelector('button').disabled = false
    }
  })
  $('enrollment').onsubmit = (e) => {
    e.preventDefault()
    if (!email || waiting) return
    if (source.closed) return notice('The account page was closed. Reopen the site and try again.')
    waiting = true
    $('enrollment').querySelector('button').disabled = true
    notify('enroll')
  }
  notify('ready')
}

// The viewer may be served by an older signed Mac app. Use its existing
// controls so that host policy, audio activation and mic checks still apply.
function viewerPreferences() {
  const pointer = $('pointer')
  const speaker = $('speaker')
  const mic = $('mic')
  const live = $('live')
  const pressed = (button) => button.getAttribute('aria-pressed') === 'true'
  let key, restoreMute, restoreViewOnly, restoreMic, pendingSpeaker, pendingMic
  let revision = 0
  function read(button) {
    try {
      return localStorage.getItem(key + button.id)
    } catch {
      return null
    }
  }
  function save(button) {
    try {
      localStorage.setItem(key + button.id, String(pressed(button)))
    } catch {
      // Private browsing can disable storage.
    }
  }

  // Only explicit toggles change preferences. Disconnects, permission
  // changes and backgrounding the tab also reset controls programmatically.
  let wasEnabled
  pointer?.addEventListener(
    'click',
    () => {
      wasEnabled = pressed(pointer)
    },
    true
  )
  pointer?.addEventListener('click', () => {
    if (wasEnabled !== pressed(pointer)) save(pointer)
  })
  speaker.addEventListener(
    'click',
    () => {
      restoreMute = false
      pendingSpeaker = true
    },
    true
  )
  new MutationObserver(() => {
    if (pendingSpeaker) {
      pendingSpeaker = false
      save(speaker)
    } else if (restoreMute && pressed(speaker)) {
      restoreMute = false
      speaker.click()
    }
  }).observe(speaker, { attributes: true, attributeFilter: ['aria-pressed'] })

  mic.addEventListener('click', () => {
    revision++
    pendingMic = pressed(mic)
    if (!pendingMic) save(mic)
  })
  new MutationObserver(() => {
    if (!pendingMic) return
    if (!pressed(mic)) pendingMic = false
    else if (mic.title === 'Mute microphone') {
      pendingMic = false
      save(mic)
    }
  }).observe(mic, { attributes: true, attributeFilter: ['title', 'aria-pressed'] })

  new MutationObserver(async () => {
    const attempt = ++revision
    if (live.hidden) return
    if (restoreViewOnly && pressed(pointer)) pointer.click()
    restoreViewOnly = false
    const resume = restoreMic
    restoreMic = false
    if (!resume || document.hidden) return
    try {
      const permission = await navigator.permissions.query({ name: 'microphone' })
      if (
        permission.state === 'granted' &&
        attempt === revision &&
        !pendingMic &&
        !document.hidden &&
        !live.hidden &&
        !pressed(mic)
      )
        mic.click()
    } catch {
      // Browsers without a permissions API require a fresh tap.
    }
  }).observe(live, { attributes: true, attributeFilter: ['hidden'] })

  return (id) => {
    revision++
    key = 'dive:controls:' + id + ':'
    restoreMute = read(speaker) === 'false'
    restoreViewOnly = pointer && read(pointer) === 'false'
    restoreMic = read(mic) === 'true'
    pendingMic = pendingSpeaker = false
  }
}

// Only the dashboard chooses a device. Reloads and expired selections return
// to /app without rendering the standalone hub's sign-in or computer list.
async function openStream(connect, idle) {
  const back = () => location.replace('/app')
  $('retry').textContent = 'My computers'
  $('retry').onclick = back
  $('endLogout').onclick = async () => {
    try {
      await api('/api/logout')
      back()
    } catch (error) {
      if (error.message === 'login') back()
      else notice(message(error))
    }
  }
  try {
    const raw = sessionStorage.getItem('dive:view')
    sessionStorage.removeItem('dive:view')
    const choice = JSON.parse(raw)
    if (!Number.isFinite(choice?.at) || !['online', 'unlockable'].includes(choice.status))
      return back()
    const result = await api('/api/me', {}, false, AbortSignal.timeout(8000))
    if (!idle()) return
    const age = Date.now() - choice.at
    const device = result.devices.find((item) => item.id === choice.id)
    if (age < 0 || age >= 15000 || device?.status !== choice.status) return back()
    connect(device.id, device.status === 'unlockable', device.name)
  } catch {
    if (idle()) back()
  }
}

export function login(startSession, idle) {
  const select = viewerPreferences()
  function connect(id, ...args) {
    select(id)
    startSession(id, ...args)
  }
  if (location.pathname === '/stream') return openStream(connect, idle)
  let request,
    email,
    account,
    countdown,
    popup,
    timer,
    refreshing = false,
    reconnecting = false,
    rendered
  const submit = $('verify').querySelector('.primary')
  const field = $('code')
  const buttons = [$('login').querySelector('button'), $('again'), $('change')]
  function start() {
    clearInterval(countdown)
    reconnecting = false
    document.body.classList.remove('reconnecting')
    request = account = rendered = undefined
    $('computers').replaceChildren()
    field.maxLength = 6
    $('again').hidden = false
    field.setAttribute('aria-label', 'Six-digit code')
    field.value = ''
    $('state').textContent = 'Available'
    show('login', 'Sign in with email', 'We’ll email you a one-time sign-in code.')
  }
  function report(error) {
    if (error.message === 'login') start()
    notice(message(error))
  }
  async function send(emailAddress) {
    buttons.forEach((b) => (b.disabled = true))
    notice()
    $('state').textContent = 'Sending…'
    try {
      const result = await api('/api/request', { email: emailAddress })
      request = result.request
      email = emailAddress
      field.value = ''
      submit.disabled = true
      show(
        'verify',
        'Check your email',
        'Enter the six-digit code sent to ' + email + '. It expires in 5 minutes.'
      )
      clearInterval(countdown)
      const until = Date.now() + 60000
      function tick() {
        const seconds = Math.ceil((until - Date.now()) / 1000)
        $('again').textContent = seconds > 0 ? 'Resend in ' + seconds + ' s' : 'Resend'
        if (seconds <= 0) {
          clearInterval(countdown)
          $('again').disabled = false
        }
      }
      countdown = setInterval(tick, 1000)
      tick()
    } catch (e) {
      report(e)
      $('again').disabled = false
    } finally {
      buttons[0].disabled = buttons[2].disabled = false
      $('state').textContent = 'Available'
    }
  }
  $('login').onsubmit = (e) => {
    e.preventDefault()
    send($('email').value.trim())
  }
  $('change').onclick = start
  $('again').onclick = () => send(email)
  field.oninput = () => {
    field.value = field.value.replace(/\D/g, '').slice(0, field.maxLength)
    submit.disabled = field.value.length !== 6 && field.value.length !== 16
  }
  $('verify').onsubmit = async (e) => {
    e.preventDefault()
    if (!request || submit.disabled) return
    submit.disabled = true
    const code = field.value
    field.value = ''
    try {
      const result = await api('/api/verify', { request, code })
      if (result.second) {
        request = result.request
        clearInterval(countdown)
        $('again').hidden = true
        field.maxLength = 16
        field.setAttribute('aria-label', 'Authenticator or recovery code')
        show(
          'verify',
          'Authenticator code',
          'Enter six digits from your authenticator. Using your 16-digit recovery code instead turns off 2FA.'
        )
        field.focus()
        return
      }
      request = null
      clearInterval(countdown)
      $('email').value = ''
      await refresh()
    } catch (err) {
      report(err)
    }
  }
  const labels = {
    online: 'Available',
    locked: 'Mac locked',
    unlockable: 'Mac locked',
    permission: 'Allow screen recording on your Mac',
    busy: 'In use',
    offline: 'Disconnected',
  }
  function card(device) {
    const row = document.createElement('li')
    row.className = 'computer'
    const info = document.createElement('button')
    info.className = 'details'
    info.setAttribute('aria-expanded', 'false')
    const name = document.createElement('strong'),
      state = document.createElement('span')
    name.textContent = device.name
    state.textContent = labels[device.status]
    state.className = device.status
    info.append(name, state)
    const join = document.createElement('button')
    const unlock = device.status === 'unlockable'
    join.textContent = unlock ? 'Unlock' : 'Connect'
    join.className = 'primary'
    join.disabled = !unlock && device.status !== 'online'
    join.onclick = () => connect(device.id, unlock, device.name)
    const more = document.createElement('div')
    more.className = 'more'
    more.hidden = true
    info.onclick = () => {
      more.hidden = !more.hidden
      info.setAttribute('aria-expanded', String(!more.hidden))
    }
    const remove = document.createElement('button')
    remove.textContent = 'Unlink computer'
    remove.onclick = async () => {
      if (!confirm('Unlink ' + device.name + '? This will end the stream.')) return
      try {
        await api('/api/remove', { id: device.id })
        await refresh()
      } catch (e) {
        report(e)
      }
    }
    more.append(remove)
    row.append(info, join, more)
    return row
  }
  async function refresh() {
    if (refreshing || !idle()) return
    refreshing = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    try {
      const result = await api('/api/me', {}, false, controller.signal)
      if (!idle()) return
      if (reconnecting || account !== result.email) {
        reconnecting = false
        document.body.classList.remove('reconnecting')
        account = result.email
        show('dashboard', 'My computers', account)
        $('state').textContent = 'Signed in'
      }
      const current = JSON.stringify(result)
      if (rendered !== current) {
        rendered = current
        $('computers').replaceChildren(...result.devices.map(card))
        $('empty').hidden = result.devices.length > 0
        $('link').textContent = result.devices.length
          ? 'Link another computer'
          : 'Link this computer'
      }
    } catch (e) {
      if (!idle()) return
      if (e.message === 'login') {
        const initial = !account
        start()
        if (!initial) notice(message(e))
      } else {
        // A failed refresh is not evidence that the user signed out. Keep
        // the current dashboard and let the regular status poll recover it.
        reconnecting = true
        document.body.classList.add('reconnecting')
        $('state').textContent = 'Reconnecting'
        if (!account) show(null, 'Reconnecting…', 'Waiting for the network.')
        else notice('Reconnecting… Your computer list may be out of date.')
      }
    } finally {
      clearTimeout(timeout)
      refreshing = false
    }
  }
  $('link').onclick = () => {
    notice()
    popup = window.open(local + '/link-computer', '_blank', 'popup,width=540,height=620')
    if (!popup) return notice('Allow pop-ups in your Mac browser to link this computer.')
    clearTimeout(timer)
    timer = setTimeout(
      () => notice('Open Tesla Dive on this computer and try linking it again.'),
      8000
    )
  }
  window.addEventListener('message', async (e) => {
    if (!popup || e.source !== popup || e.origin !== local || !account || !idle()) return
    clearTimeout(timer)
    if (e.data?.type === 'ready') popup.postMessage({ type: 'account', email: account }, local)
    if (e.data?.type === 'linked') notice(hints.linked)
    if (e.data?.type === 'complete') {
      popup = null
      await refresh()
      setTimeout(() => {
        if (account) refresh()
      }, 700)
    }
    if (e.data?.type === 'enroll') {
      try {
        const grant = await api('/api/enroll')
        if (e.source === popup && idle()) e.source.postMessage({ type: 'grant', ...grant }, local)
      } catch (err) {
        e.source.postMessage({ type: 'grant' }, local)
        report(err)
      }
    }
  })
  async function logout(all = false) {
    try {
      await api(all ? '/api/logout-all' : '/api/logout')
      location.reload()
    } catch (e) {
      if (e.message === 'login') location.reload()
      else notice(message(e))
    }
  }
  $('logout').onclick = $('endLogout').onclick = () => logout()
  $('logoutAll').onclick = () => {
    if (confirm('Sign out of all browsers and end all streams for this account?')) logout(true)
  }
  function checkStatus() {
    if ((account || reconnecting) && !document.hidden) refresh()
  }
  setInterval(checkStatus, 5000)
  document.addEventListener('visibilitychange', checkStatus)
  window.addEventListener('online', checkStatus)
  return refresh()
}
