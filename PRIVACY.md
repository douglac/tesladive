# What Tesla Dive shares

The operator depends on the address you visit. At [dive.stateroom.build](https://dive.stateroom.build/) the Tesla Dive operator runs the hub. In a [self-hosted installation](docs/SELF_HOSTING.md), the person who runs that hub controls account data, the mail provider configuration and the HTTPS endpoint.

## Before streaming

- The hub receives your email address and the connection IP. Resend and your mailbox provider handle the destination and the sign-in code. The sender is configured on the hub. Never send credentials to maintainers.
- Verification uses a six-digit code valid for five minutes. The hub keeps a keyed proof of the email code in memory. If two-factor authentication is enabled, the hub also checks an authenticator or recovery code. Successful verification of all required factors creates a session lasting up to 12 hours. The HTTPS site uses a Secure, HttpOnly, SameSite=Strict cookie. A server restart clears sessions and pending codes.
- The hub keeps the current list of linked devices in memory. A registration contains a pseudonymous account identifier, the device ID, its display label and an expiration time. The Mac keeps one opaque link key. The name you choose stays in memory. After a restart, look for a short Mac identifier.
- While linked, the agent maintains a connection and reports availability. The hub can observe which computer is online or busy. Starting the app and linking a device do not start screen capture.

The optional **Keep Display Awake While Dive Is Running** menu preference is stored locally. When enabled, the app requests that macOS keep the display on even while the service is waiting for a viewer. An unlocked computer is accessible to people nearby. Use this setting only in a secure location. Quitting the service releases the request. With both local options enabled, the app requests system wakefulness during a lock while allowing the display to sleep.

## Optional Mac login

The public service blocks remote lock-screen sessions. This section covers self-hosted login.

**Prepare Remote Unlock…** is available only after local opt-in. The current Mac account signs in to Screen Sharing in a native dialog. A short-lived helper receives the fields through a private pipe, answers the local Apple challenge, clears its input buffer and exits. Dive does not store the password in a file, preferences, Keychain, command line, log or service. Neither the browser nor the hub receives those fields. The Mac keeps the authenticated connection open. It requests no screen pixels while waiting.

A signed-in viewer can interact with a prepared lock screen. User names and notifications may be visible. If macOS asks for a password, the browser forwards your keystrokes through the encrypted connection to your Mac. It clears the field after each edit and tracks only the count for feedback. Dive never replays the password used to prepare the connection. A compromised viewer, operator, served script, extension or keyboard can still observe what you type. Only use trusted devices and operators.

Once the native app reports an unlocked console, Dive closes the browser's Screen Sharing keyboard and image stream. The local connection remains open until the stream ends to avoid an immediate lock. It can carry clicks, scrolling and dragging if you enable them separately. The Mac may continue to show its screen observation indicator and may lock again on disconnect. Dive does not change the lock policy.

## Optional display mirroring

Single Display Mode is off by default. When you enable it, a viewer authorized to stream this Mac can mirror its desktop across the connected screens. All monitors can show private information, including windows from other desktops. The display choice and resolution preference stay on your Mac. The viewer receives availability and mirroring status over the encrypted connection.

## Optional remote clicks

**Allow Remote Clicks** is off by default. When enabled, any viewer with access to a live stream can click, scroll and drag on the Mac. This can activate links, change settings or confirm actions in an application. The viewer sends encrypted coordinates, scroll distances or a drag destination, a gesture number and a frame number to the Mac. Dive uses that information in memory for delivery and acknowledgment. It does not log or archive the coordinates.

The orange pointer indicates that taps will send clicks. The viewer's switch is a convenience for that session. To withdraw permission, turn off the preference on the Mac. For sessions using Accessibility, you can also revoke that system permission in macOS. Existing Screen Sharing sessions can still handle clicks if the Dive preference remains on.

## Optional typing

**Allow Remote Typing** is off by default. With both input permissions enabled, the Mac checks Accessibility metadata for the focused control after a viewer click. It does not read the field's value, selected text, title or URL for detection. The viewer learns whether it can type at the clicked location. The field contents may still be visible in the picture.

The browser forwards edits over the encrypted stream and clears its input after each committed edit. Dive does not archive edits or use the Mac clipboard. The receiving app, the browser, a keyboard provider or an input method can retain what you type. Avoid entering secrets. Disable typing in the Mac menu to withdraw permission.

## During interruptions

The open tab keeps the selected computer in memory and checks its availability until the stream returns, you cancel or access ends. The hub retains up to 64 stopped selection identifiers per login in memory. The viewer clears the old picture, chat, microphone and pending edits. It does not save credentials to unlock the Mac again. Close the tab or cancel retries before leaving a shared device.

## During streaming

The main display may show private documents, windows and notifications. The app excludes its own windows and audio from capture. Other system audio can be heard by the viewer. Some protected content may be omitted by macOS. The browser does not request a camera.

The viewer microphone starts off. If enabled, voice is routed to BlackHole on the Mac. Any application using that input can receive it. An assistant listening on the Mac may take actions or send speech to its own provider. Review that application's privacy settings separately. Text chat is displayed on the two endpoints and kept in memory for the current stream only.

Media, chat and WebRTC signaling are encrypted by the endpoints. The hub and HTTPS provider can observe metadata, connection times, traffic sizes and login information. A party that controls the site can alter the code received by the browser. A participant can record a stream independently. See [SECURITY.md](SECURITY.md) for the trust assumptions.

WebRTC can disclose network addresses to the peer. Public modes use Cloudflare and Google STUN for connectivity discovery. The Mac may share private network addresses with the paired browser when both endpoints report the same public address or in local mode without STUN. Screen images, sound, voice, chat, clicks and typing travel directly over WebRTC by default. If the direct connection fails or takes longer than ten seconds, Tesla Dive Cloud automatically uses encrypted Relay. The hub then forwards encrypted packets and can observe their timing and size. On supported Macs, Dive retries direct WebRTC during Relay. The viewer stores local counts of connection outcomes and failures. The diagnostics show candidate address families without storing IP addresses. Self-hosted installations can separately enable encrypted lock-screen sign-in through the hub. The hosted service and Cloudflare tunnel modes also use Cloudflare for HTTPS. Self-hosting behind another proxy changes that TLS provider. Tesla Dive does not add analytics or advertising scripts.

## Storage and removal

| Location | Contents and retention |
| --- | --- |
| Hub process | Pending codes for up to five minutes, linking grants for one minute and sessions for up to 12 hours. Device presence, labels and revocations stay in RAM for the active link lifetime. Restarting clears all of them. |
| Mail limits | In-memory keyed address and IP counters for an hour. Only timestamps are needed for the rolling daily quota. Short request limits also use the connection IP in memory. |
| Hub configuration | Mail sender, provider credential, optional recipient allowlist and optional deployment key. The hub does not archive streams. Only the operator configures these settings. |
| Optional second factor | The hub stores an email digest, authenticator secret, recovery code digest and last accepted counter in `.dive/authenticators.json` across restarts. Disabling the factor or using the recovery code removes the enrollment. Protect the file and any backups as credentials. |
| Optional computer password | The Mac stores a salt, password digest and attempt history in `.dive/access.key`. Removing the computer password clears this local record. |
| Mac agent | One opaque link key bound to the service in `.dive/computer.key`. It contains no email or computer name. The file is private to the current user and removed on unlink or receipt of revocation. The agent keeps up to three unlock start times in memory for five minutes. |
| Browser | HttpOnly session cookie. The server enforces the 12-hour limit. Session restore, saved form data, browsing history and the keyboard depend on browser settings. |
| Mac preferences | Local display, click, typing and unlock choices. A previous audio input identifier is kept until the route is restored. |

A link key expires 24 hours after issue and renews while the agent is connected. An expired or unrecognized key requires a new link. Revocations are held in memory. See [limits and key rotation](SECURITY.md#link-keys-and-revocation) for an offline or lost Mac.

The application does not archive screen content, audio, chat or keystrokes. Earlier installations may still have files until the [one-time cleanup](docs/SELF_HOSTING.md#state-migration-and-recovery). Provider records, infrastructure logs, local system diagnostics and backups are outside Dive's control.

**End the stream** with the red phone or **Dive → End Session**. **Sign out** on shared browsers. **Sign out of all browsers** invalidates the current account sessions. For a permanent local unlink, choose **Dive → Unlink This Mac**.

## Optional My Cars integration

My Cars uses a separate Tesla Fleet service. Preview uses sample data locally. When connected, the operator processes Tesla access and refresh tokens, authorized vehicles, requested data, destinations, commands and any vehicle PINs required for those commands. TLS protects the network connections. The Fleet operator can read the request contents. The service keeps Tesla tokens in memory for up to 30 days per session. The Mac stores a session handle in Keychain. Selecting Locate requests location, and opening Apple Maps shares the coordinates with Apple. Disconnecting ends this session. Revoke Tesla account permissions and remove the vehicle key separately. See [My Cars](docs/MY_CARS.md).
