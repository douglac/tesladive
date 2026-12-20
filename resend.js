// SPDX-License-Identifier: GPL-3.0-only
// Only the hub needs the email provider credential.
export function resend(key, from, request = fetch) {
  if (!key) return undefined
  return async (email, code) => {
    const message = {
      from: 'Tesla Dive <' + from + '>',
      to: [email],
      subject: 'Your Tesla Dive sign-in code',
      text:
        'Use ' +
        code +
        ' to sign in to Tesla Dive. This code works once and expires in 5 minutes.\n\nKeep this code private. If you didn’t request it, you can ignore this email.',
      html:
        '<div lang="en" style="max-width:480px;margin:auto;font:17px/1.5 system-ui;color:#18202a">' +
        '<h2>Tesla Dive</h2><p>Your sign-in code</p>' +
        '<p style="font-size:38px;font-weight:bold;letter-spacing:6px">' +
        code +
        '</p>' +
        '<p>This code works once and expires in 5 minutes.</p>' +
        '<p>Keep this code private. If you didn’t request it, you can ignore this email.</p></div>',
    }
    const response = await request('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
    })
    // Keep the provider response out of the browser and logs.
    if (!response.ok || !(await response.json()).id) throw Error('Email delivery failed')
  }
}
