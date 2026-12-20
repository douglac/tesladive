# How a connection works

Tesla Dive has three roles. A browser is the viewer. A menu app and a local Node service form the Mac agent. A single hub verifies email addresses, holds the device registry and relays encrypted messages. The agent and hub can run in one process.

```mermaid
flowchart LR
    Browser["Viewer browser"] -->|"HTTPS · email login"| Hub["Account and relay hub"]
    Hub -->|"Send code"| Mail["Resend"]
    Browser <-->|"WSS · signaling and optional login"| Hub
    Agent["Mac agent"] <-->|"Outbound WSS"| Hub
    Agent <-->|"Optional login, loopback port 5900"| Sharing["macOS Screen Sharing"]
    Agent <-->|"Loopback only"| Native["Menu app · WKWebView"]
    Native <-->|"Direct WebRTC data channel"| Browser
    Native -->|"Optional voice input"| Audio["BlackHole 2ch"]
```

## Entry points

| Layer | Start reading here |
| --- | --- |
| macOS lifecycle and user consent | [mac/main.swift](mac/main.swift), [mac/Host.swift](mac/Host.swift) |
| Capture and voice routing | [mac/Capture.swift](mac/Capture.swift), [mac/Voice.swift](mac/Voice.swift) |
| Tap gestures and Mac clicks | [web/clicks.js](web/clicks.js), [mac/RemoteClicks.swift](mac/RemoteClicks.swift) |
| Field detection and text input | [mac/RemoteTyping.swift](mac/RemoteTyping.swift), [web/typing.js](web/typing.js) |
| Viewer recovery | [web/reconnect.js](web/reconnect.js), [web/client.js](web/client.js) |
| Roles, configuration and networking | [mac.js](mac.js), [config.js](config.js), [server.js](server.js), [tunnel.js](tunnel.js) |
| Email login and Mac link keys | [accounts.js](accounts.js), [resend.js](resend.js), [link-key.js](link-key.js), [store.js](store.js) |
| Local preparation and lock screen | [mac/RemoteUnlock.swift](mac/RemoteUnlock.swift), [mac-auth.js](mac-auth.js), [screen-login.js](screen-login.js), [web/unlock.js](web/unlock.js) |
| Device presence and pairing | [hub.js](hub.js), [computer.js](computer.js) |
| Browser and embedded Mac page | [web/login.js](web/login.js), [web/client.js](web/client.js), [web/secure.js](web/secure.js) |
| Image, audio and transport | [web/direct.js](web/direct.js), [web/media.js](web/media.js), [web/audio.js](web/audio.js), [web/mic.js](web/mic.js) |

## Link a Mac

1. The browser requests an email challenge. The hub creates a random request identifier and six-digit code. It keeps a keyed proof in memory, applies quotas and hands the message to the configured sender. Enrolled accounts must also pass the authenticator or recovery check before session creation. The hub persists enrollments in its private state directory.
2. Linking opens the agent's local enrollment page. Both windows validate the exact origin and the other window's identity. The user sees the email and confirms a name on the Mac.
3. A signed-in browser requests a one-use grant that expires in 60 seconds. The agent redeems it with the hub. Only the Mac receives the link key. The local file includes an issuer fingerprint so an old key cannot be sent to a different origin.
4. The hub uses Node's HKDF with the deployment key and issuer to separate account identification from link protection. A keyed account identifier, random device ID and expiration time are sealed with AES-256-GCM and a fresh 96-bit nonce. The key contains no email, label, login password or browser access. A missing deployment key selects process-only keys.
5. The Mac connects outbound, presents its link key over the authenticated service transport and reports availability. The hub validates ownership, policy and expiry before registering the device in memory. It renews a connected agent halfway through the 24-hour lifetime. The Mac replaces the private file atomically.
6. The account list and revocation set are in memory. Connected Macs repopulate the list after a restart when the deployment key and issuer stay the same. Browser sessions always need a fresh code after a hub restart. See the [revocation limits](SECURITY.md#link-keys-and-revocation).

## Start a stream

1. The viewer opens the authenticated WebSocket and selects a device ID. The hub checks account ownership, availability and exclusive use. It assigns a random channel ID and asks the agent to start. When configured, the agent checks the separate [computer password](computer-password.js) before allowing access.
2. The agent offers a one-use local token to the embedded page. The Mac sends a commitment to its ephemeral P-256 public key. The viewer responds with its ephemeral key. After the Mac reveals its key, the viewer checks the commitment.
3. Web Crypto derives independent AES-GCM keys with HKDF-SHA-256. It binds the ordered public keys and channel ID to the session. The session prefix is `p2p/` for direct connections and `relay/` for encrypted Relay. Signaling and stream packets use separate directional keys with strict sequence counters.
4. For direct connections the peers exchange encrypted SDP and ICE via the hub. The Mac waits for the first authenticated open message on the selected transport before invoking ScreenCaptureKit. The viewer requests JPEG frames, with two requests in flight on Relay and two to five on direct connections, backing off if latency rises or throughput stalls. The longest display axis is capped at 1600 pixels. The viewer targets up to 15 fps on direct connections with Mac 0.2.16 and 12 fps on Relay or older Macs. With support on both ends, identical JPEGs use an encrypted frame header only, with a full refresh at least every two seconds during continuous streaming.
5. A single reliable, ordered WebRTC data channel carries images, chat, sound, voice, input and heartbeats. Neither endpoint configures TURN. This is the default transport. Loss of the data channel stops sharing. The WebSocket stays open for signaling, session expiry and revocation. The dedicated Cloud hub rejects legacy clients and lock-screen requests. After the Mac reports a live direct session, the hub drops binary packets in both directions, including late ICE candidates. When both endpoints support automatic switching, the Cloud viewer requests Relay over encrypted signaling after a direct setup failure or 60 seconds without an open channel (16 seconds on older Macs). The Mac acknowledges over the same ordered signaling path. Both endpoints use separate Relay keys within the authorized session before capture. The hub enables forwarding for this session when the Mac reports the switch at stream start. A 0.2.9 Mac instead requires a new authorized channel. The same encrypted packets then travel over WebSocket. From Mac 0.2.15, compatible peers retry WebRTC over encrypted Relay after 5 seconds, doubling the delay up to 60 seconds. Each side sends a final ordered marker on Relay before routing new packets over the direct data channel. Incoming direct packets wait for the matching marker. The existing authenticated stream continues with its current counters. A failure after committing requires reconnection. Self-hosted lock-screen sign-in remains a separate encrypted protocol through the hub.

The transport protects media from a passive relay. The hub controls authentication, routing and the browser code. There is no independent verification of peer identity against a malicious operator. See the [security model](SECURITY.md).

## Temporary display mirroring

The Mac advertises display availability and accepts a boolean request on the authenticated stream. It owns the policy, display identifiers and resolution choice. A separate instance of the signed executable scopes Core Graphics changes to the lifetime of a pipe using the app-only configuration option. Closing the pipe on stop, disconnect, lock or parent exit lets macOS restore its session layout. Existing mirror sets are excluded. The worker only configures the exact set of displays selected by the parent.

A switch stops capture, reopens ScreenCaptureKit against the selected source, clears the old input frame history and resumes the same encrypted channel. The synthetic host uses in-memory state and never launches a mirroring process.

## Optional primary clicks

The viewer advertises click support in the encrypted open message. The host reports the Mac's local permission in the live response and updates it on heartbeats. Older peers keep the original viewer behavior. The browser maps a primary tap into the displayed image, accounting for the canvas rectangle, zoom, scroll position and centered black bars. It sends one normalized point, a monotonically increasing ID and the last drawn frame ID over the existing ordered encrypted channel. The viewer waits for acknowledgment and never retries a click.

The embedded page checks the frame against the last 32 sent frames and a 2.5 second age limit using its own clock. The Mac checks local consent, an unlocked console, an active capture, a recent frame request, unchanged display geometry, coordinates and click order. It allows at most one click or drag per 100 ms. At normal zoom, the viewer groups wheel and swipe distances into 50 ms batches bounded to 480 pixels per axis. The Mac enforces a separate 25 ms scroll interval. Holding for 500 ms before moving selects a drag. The viewer sends its endpoints on release so a network interruption cannot strand a remote button press. Only taps trigger field detection. For clicks and drags the Mac constructs a move, primary press, optional drag and release locally.

For a single display after browser unlock, the menu posts to the agent's loopback-only `/click` route with a per-process credential and the **stream** channel. The agent requires a fresh opted-in menu heartbeat, a matching live session and the retained Screen Sharing connection. It checks the display aspect ratio against the initial framebuffer size before scaling to RFB pixels. The agent writes only fixed [RFB pointer events](https://www.rfc-editor.org/rfc/rfc6143#section-7.5.5). The browser cannot send raw RFB messages after login.

Other sessions use Core Graphics on the main display when macOS grants [event posting permission](https://developer.apple.com/documentation/coregraphics/cgpreflightposteventaccess()). Acknowledgment means that the Mac issued the click. Individual apps can ignore input.

## Optional text input

After a successful click, the opted-in Mac checks the foreground app's focused Accessibility element. The tap must fall inside an enabled, writable text field, text area or combo box. Secure fields, protected content and secure event input are excluded. The Mac queries metadata and retains an opaque field reference. The encrypted reply contains only the click ID and an open or close flag.

The browser accepts a positive reply for the latest tap for up to 2.5 seconds. It focuses a local field, handles composition and clears each committed edit. The host checks the click, a recent frame, permission, process and focused field before delivering each edit. Supported operations are a bounded text insertion, Backspace and Enter. The Mac constructs modifier-free events for that process. It rejects control characters, shortcuts and arbitrary key codes. Another click, lost focus, permission changes, disconnect or 90 seconds without edits invalidates the field.

## Audio and shutdown

The Mac sends mono PCM at 24 kHz and excludes its own process audio. A microphone gesture requests browser permission. A worklet or compatible fallback converts samples to PCM. The Mac routes it only to a prepared BlackHole input. A hidden viewer shuts down the microphone. Missing voice blocks trigger a timeout on the Mac.

Either endpoint can stop the stream. Logout closes the browser's streams. Removing the device closes the agent connection. A stale menu heartbeat, a missing frame request, a lost socket or a Mac lock event also triggers cleanup.

## Network recovery

The agent retries its presence connection independently. The hub uses close code `4014` for transport interruptions, including backpressure and stream setup timeouts. A lost viewer socket, a stalled frame or a missing heartbeat also triggers recovery. The browser clears the old picture, input, chat, microphone, timers, socket, peer connection and keys. It discards late messages and decoding results from older connections.

The open tab retains the selected device ID and a random identifier for that selection in memory. It polls the authenticated device list with an eight-second request timeout. Delays start at 500 ms, double to 10 seconds and stay there without an attempt limit. Returning to the tab or receiving an online event wakes a scheduled retry. Only an available, still-linked Mac can start a fresh handshake. The delay resets on the first new picture. A busy Mac is never displaced. If the Mac locks, the viewer may start another sign-in explicitly.

Cancel, logout, login expiry, unlinking and deliberate stops prevent recovery. The hub remembers up to 64 stopped selection IDs per login in memory so a dropped stop notification cannot reopen the stream. This identifier confers no access. Every connection requires a valid login, device ownership and fresh session keys.

## Optional browser sign-in to a locked console

The owner enables remote unlock and chooses **Prepare Remote Unlock…** while at the Mac. The native menu checks the current console and local Apple Screen Sharing service. The password goes through an anonymous pipe to a one-shot helper, never through an HTTP handler. The helper uses the pinned noVNC crypto module for Apple's local RFB type 30 challenge. The local agent accepts the helper only on the private listener with the per-launch menu token and no browser Origin. It accepts only a shared Apple session at `127.0.0.1:5900`.

The Mac strips the desktop name from ServerInit and holds the open socket, requesting no pixels. An opt-in, a live menu, a locked console, capture permission and a ready connection are required to advertise `unlockable`. A viewer selecting that state gets an exclusive two-minute channel. The hub checks ownership and session validity. The agent limits starts to three per five minutes in memory.

The viewer and agent establish fresh encryption keys scoped to the login channel. Only a verified open message can consume the prepared socket. The pinned noVNC adapter joins the negotiated connection at ServerInit. No remote endpoint can start Apple authentication, supply its challenge or select a different authentication method. The agent bounds queued frame bytes, gates input on the first framebuffer request and filters messages. The browser exposes only a masked input for macOS lock-screen keystrokes.

The transition requires an authenticated, shared Apple session and an unlocked console reported by the native app. Some macOS configurations immediately lock again when Screen Sharing disconnects. The agent drops the login protocol, keys and input handlers and keeps only the loopback connection open. It discards any remaining VNC data locally. The app menu indicates this connection.

The agent includes the login channel ID in the online update. The hub keeps the same authenticated viewer socket reserved and discards late login packets. The browser disconnects noVNC, clears the controls and acknowledges the switch within ten seconds or the remaining login time, whichever is shorter. The hub assigns a new channel, identifies the previous one to the agent and starts ordinary pairing with fresh keys. Only the signed-in viewer that started this login can continue. ScreenCaptureKit still requires the authenticated stream opening message.

Canceling, leaving the login page, losing the native heartbeat, disabling the option, revocation or expiry closes the login. During a stream started this way, the local connection and the stream end together, including on lock or disconnect. Recovery never reuses a Screen Sharing session, resubmits credentials or starts another password attempt automatically.

## Display availability

[mac/DisplayActivity.swift](mac/DisplayActivity.swift) holds a local macOS activity token only when the menu option is enabled, the service is running and the console is unlocked. Polling reuses the same token. Locking releases the display request. When both options are on, the locked console gets a system-only request so it can receive a login. Switching sessions, sleeping, disabling the option or stopping the service releases the corresponding activity. After local authentication, the next availability update can acquire a new token. This preference is independent of the streaming activity and cannot be enabled by a remote viewer.

## Network boundary

All listeners bind to IPv4 loopback. The local Mac API and embedded page use port 4765. The public frontend forwards only to port 4766 for a custom hub or quick tunnel, or 4767 for the managed connector. The standalone server has no private listener. The separate agent has no public listener. The hub runs in a single process with in-memory accounts, rate limits, revocations and presence. Multiple independent replicas would partition that state.
