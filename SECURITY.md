# Security policy

## Report privately

For an upstream issue, use [GitHub private vulnerability reporting](https://github.com/douglac/tesladive/security/advisories/new) when enabled. During a private preview, contact the repository owner through the private channel used to grant you access. For an operational incident on a self-hosted server, contact its operator first. Do not open a public issue or attach real credentials, one-time codes, account emails, screen images or raw network captures.

Include the affected commit, OS and browser versions, deployment mode, impact and the smallest reproduction using a disposable account and synthetic media. The current development branch is the supported preview. No independent security audit has been completed.

## What access means

Sign-in starts with an email code. Enable two-factor authentication in the dashboard to require an authenticator code as well. Store the recovery code offline. Using it turns off the second factor and invalidates existing sessions. Enroll again after recovery.

By default a signed-in browser can see the main display and hear system sound on a linked, available Mac without local approval. To require an additional secret per connection, choose **Settings → Computer Password…** on that Mac. Use a unique Dive password, distinct from your macOS login. This check also applies before remote unlock. If voice is enabled, they can send audio to a listening application. Protect the mailbox, the local Mac user, trusted browser profiles and the TLS endpoint.

The operator is trusted to authorize sessions, route peers honestly and deliver the correct JavaScript. Transport encryption does not protect against a compromised operator, modified frontend, malicious browser extension or compromised endpoint. A trusted HTTPS terminator can see cookies, credentials and login traffic. Direct WebRTC may reveal network addresses to the peer.

## Link keys and revocation

The agent's private link key lets it register as a computer. A viewer still needs an authenticated email session for the same account. Use a separate random `DIVE_LINK_KEY` for each hub. Keep the hub key off separate agents. Rotating it invalidates all Mac keys on the next hub start. Without it, links are valid only for the current server process.

On **Unlink computer**, the hub stops the stream and rejects that device until its issued key expires. An online agent removes its local file when it receives the revocation. Use **Unlink This Mac** to delete the key directly on a reachable Mac.

**A restart clears the revocation list.** A copied key or an offline Mac that missed the revocation can register again after restart until that key expires. The lifetime is 24 hours with renewal halfway through while connected. If a Mac or key is lost, sign out all browsers, revoke the device, secure the mailbox and rotate the hub key before restarting to invalidate every copy. Re-link trusted Macs afterward. This is the trade-off for a hub with no durable record of users or devices.

## Optional primary clicks

Leave **Allow Remote Clicks** off on a shared or untrusted account. With it on, a signed-in viewer can act with the current user's privileges by clicking, scrolling and dragging in apps, including actions with irreversible consequences. No local confirmation is requested for each click. A malicious viewer can issue clicks without a touch gesture. Browser controls and a view-only toggle are not authorization boundaries. The Mac must enforce its own preference. Disable it on the Mac to revoke click access. Stop the session if you see unexpected activity.

The authenticated local Screen Sharing connection can deliver clicks after remote sign-in. Other sessions require Accessibility access for event posting. The two permissions are independent. Revoke both macOS permissions if you no longer use the app.

## Optional remote typing

Leave **Allow Remote Typing** off unless you trust every viewer. This permission requires remote clicks and Accessibility access. Enter can submit forms or run commands in some apps. A viewer with text entry and click access may have considerable control over your account.

Dive declines fields marked secure by macOS. An app can misreport its controls and focus can move between validation and event delivery. Never use the stream keyboard to send passwords or other secrets. To stop text input, disable the menu preference or end sharing. Revoke Accessibility access if you no longer need it.

## Network loss

An open, signed-in viewer can reconnect automatically when the network and Mac return. Close the tab or choose **Cancel** when you leave a shared device. To revoke access from a different browser, sign out all browsers or unlink the computer. Automatic retries never extend a login, re-enable a muted microphone or reuse a Mac password.

## Optional remote sign-in to macOS

Remote unlock is off by default. Restrict Apple Screen Sharing to the current account, keep TCP 5900 private and leave generic VNC passwords disabled. The Mac must be awake, signed in and trusted. Prepare the connection locally, then lock the Mac. A prepared connection is sensitive even before it requests pixels. Use **Cancel Remote Unlock** if you no longer need it.

The native menu passes the password to a dedicated process over a private pipe. The process uses only the local Apple challenge, exits after one attempt and never passes plaintext login fields to the service or browser. The app relies on the integrity of the Mac, the bundled code, the installed Node runtime and the local Screen Sharing listener. A compromised local account or malicious executable can observe sensitive input. Do not prepare access on a shared or untrusted Mac.

A signed-in viewer can see the lock screen and interact with it, including notifications. The site handles keystrokes if macOS asks for a password. A hostile script, keyboard, browser or operator can observe them before encryption. During the interval before a native state change reaches the viewer, the desktop might become visible or receive input. If you suspect exposure, cancel the preparation, stop Screen Sharing, sign out all browsers and change the Mac password on a trusted device.

## Invariants for contributors

- Keep the private API and host page on loopback. Never publish port 4765. Only explicitly listed assets are web-accessible. The hub requires HTTPS at its trusted edge, a known host and exact browser origins.
- Bind browser requests to an authenticated session and verify device ownership on the server. Keep grant redemption single use, check opener origins and retain local confirmation of enrollment. Never forward an old device secret to a different hub.
- Limit codes to five minutes and five attempts. Allow a resend after 60 seconds or a fresh request once verification succeeds. Limit delivery attempts to five per address per hour, ten per IP per hour and 40 per hub per rolling day. Use a recipient allowlist for personal servers. These in-memory quotas reset on restart. Set independent provider limits for your deployment.
- Preserve authenticated messages, sequence checks and per-session keys. Verify the encrypted open message before capture. Stop on disconnect, revocation and inactivity. Keep visible indicators on the Mac during streaming and voice input.
- Never store or replay a password. After unlock, detach all browser RFB input and framebuffer handling before requesting a fresh stream channel on the same viewer socket. The local connection must close with the stream.
- Require native opt-in, a live unlocked screen and recent frames for all pointer gestures. Keep the loopback click route restricted to the current menu and stream. Reject out-of-bounds, delayed and repeated requests. Require separate typing permission and revalidate the focused element for every edit. Reject raw key codes, modifiers, clipboard operations and arbitrary mouse events.
- Request the browser microphone only for an explicit user action. Route voice only to the selected virtual device.
- Use restricted, sending-only mail credentials. Keep server secrets off viewer and agent machines. Log neither tokens nor media. Protect `.env`, `.tunnel/` and `.dive/` on disk. Keep permissions at 600 for private files and 700 for private directories.
- Run the [synthetic checks](CONTRIBUTING.md) for changes to authentication, proxy behavior, media, permissions or shutdown.

## Responding to a suspected leak

Sign out all browsers, unlink affected devices and stop the hub or agent if necessary. Secure the mailbox. Rotate affected provider credentials and confirm the old ones have been revoked. Inspect all branches, tags, CI logs, release archives and backups before redistributing source. Removing a value in the latest commit leaves copies in older history.

## Triage and containment

Report suspected exposure privately even if the affected commit was removed. Identify the component, affected versions, deployment mode and permission required. For My Cars omit VINs, driver information, precise locations, OAuth callbacks, PINs and invitation links. Never demonstrate a problem by operating a real vehicle or someone else's Mac.

If access may have leaked, stop sharing, disconnect the agent and revoke affected sessions and links from a trusted device. Secure the mailbox. Operators should rotate exposed credentials at the issuer and review access without copying raw logs into tickets. For vehicle access, revoke the affected integration with the provider and check authorized drivers and keys.

Maintainers should acknowledge privately, assess impact, reproduce with fixtures and coordinate a fix and regression test with the reporter. Agree on disclosure timing before publishing an advisory with affected versions, mitigations and upgrade steps. Obtain consent before crediting a reporter. Keep exploit details out of public CI and issue discussions during triage.
