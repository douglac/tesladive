# Tesla Dive design decisions

Research started December 18, 2026. Updated December 19, 2026. A vehicle test on the fixed domain reached Mac sign-in and displayed a live desktop. That version used taps only for viewer controls. The new click path still needs a vehicle test. Results can vary with the model year, market, infotainment processor, network and software version.

## Browser capabilities

| Feature | Evidence and limits | Design and vehicle checks |
| --- | --- | --- |
| Display and touch | Tesla documents the [touchscreen](https://www.tesla.com/ownersmanual/model3/en_eu/GUID-518C51C1-E9AC-4A68-AE12-07F4FF8C881E.html). Web event behavior depends on the browser version. | Use large HTML buttons. Test typing, connecting, opening chat, zooming and panning. |
| Keyboard | A [Tesla input event report](https://github.com/AvaloniaUI/Avalonia/issues/22654) shows text insertion without the expected key event. | Use a native field with numeric input mode and one-time-code autofill. Read its value on input. Test pasting, leading zeros and submission with the keyboard open. |
| WebRTC | One project reports [WebRTC streaming in a Tesla](https://github.com/jreznik/tesla-streamer). An [older account](https://sidedisplay.co/story) reports missing support. Data channels may vary by firmware and network. | Try RTCDataChannel first. Switch automatically to encrypted Relay on Cloud after setup fails. |
| WebSocket | [Moonlight Web tests](https://github.com/MrCreativ3001/moonlight-web-stream/issues/63) reported WebSocket streaming in a car in 2026. | The public service requires authenticated binary WSS even when images travel directly. |
| Video and JPEG | Reports cover [full-screen video](https://www.notateslaapp.com/news/4621/tesla-adds-bookmark-syncing-larger-content-full-screen-video-and-camera-support-to-browser-in-202626-update) and [individual JPEG frames on a canvas](https://madpowah.github.io/2026/06/03/tesla-browser-video-bypass.html). Codec support, performance and continuous MJPEG remain uncertain. | Draw individual JPEGs with Image and canvas. Check motion, readability and frame rate while parked. The viewer has no dependency on H.264, WebCodecs or autoplay. |
| Microphone | A [report about 2026.26](https://www.notateslaapp.com/news/4621/tesla-adds-bookmark-syncing-larger-content-full-screen-video-and-camera-support-to-browser-in-202626-update) describes microphone and camera permissions on compatible Ryzen vehicles. The target vehicle still needs a getUserMedia test. | Request only the microphone after a tap. Keep chat available if the API or permission is missing. Disable the camera. |
| Audio | The [Model 3 manual](https://www.tesla.com/ownersmanual/model3/en_au/GUID-7A85FB6B-9DF6-4C55-A2F9-793207E48E9D.html) describes browser audio. [Moonlight users](https://github.com/MrCreativ3001/moonlight-web-stream/issues/63) reported Opus problems despite successful negotiation. | Use mono PCM through Web Audio with an explicit audio control. Test playback and microphone input in the vehicle. |
| Driving restrictions | [Tesla documents Theater playback in Park and pausing when leaving Park](https://www.tesla.com/ownersmanual/model3/en_us/GUID-79A49D40-A028-435B-A7F6-8E48846AB9E9.html). Ordinary websites may behave differently. | The site has no access to gear selection. It leaves vehicle restrictions intact. Check the picture and controls while parked. |
| Secure context | [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API) requires a secure context. The successful stream on one car used HTTPS, Web Crypto, JavaScript modules, binary WebSockets and canvas. | Check other firmware versions independently. The recording did not identify the image transport. |

## Access and communication

An early prototype used a secret URL fragment and a short password. Dive now uses a one-time email code for account access. The hub only lists computers linked to that account. The user confirms enrollment once in a local window on the Mac. Later streams can start without another confirmation. macOS screen recording permission is still required.

[ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/samplerate) supplies the main display and system audio. BlackHole 2ch sends viewer microphone audio to a listening app such as [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows). The browser asks for microphone permission after a user action. If permission is unavailable, chat still reaches a person at the Mac.

The control bar sits over the bottom corner of the picture. It collapses after six seconds and keeps the active microphone and pointer visible. The sign-in page uses native browser fields that accept a full pasted code.

### Tap to click

Some desktop actions require selecting a small target directly. The Mac owner can opt in to clicks, scrolling and dragging. A single tap refers to a recently displayed frame. Dragging a zoomed view pans locally. The viewer switch lets someone inspect the picture without sending clicks. The Mac controls authorization. Separate input paths for sign-in and [live clicks](../ARCHITECTURE.md#optional-primary-clicks) keep login keystrokes out of the normal stream.

### Open the keyboard after a confirmed tap

The viewer receives a picture. The Mac can check Accessibility metadata to identify a focused editable control without sending a list of field positions or values. The Mac must confirm the click and authorize editing. Ordinary text fields work only when the app exposes a writable control. Password fields reported as secure are excluded.

Browser support for [VirtualKeyboard.show()](https://developer.mozilla.org/en-US/docs/Web/API/VirtualKeyboard/show) varies. [WebKit describes restrictions on programmatic focus](https://bugs.webkit.org/show_bug.cgi?id=195884) outside the original user gesture. A round trip to the Mac can outlast that gesture. Dive focuses a native field and checks keyboard geometry and the [visual viewport](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport). On a touch screen, it offers compact keys after 750 ms if it detects no keyboard or typing. This is a heuristic. Floating or overlay keyboards may not resize the viewport. Check both the native and fallback paths on the target vehicle.

### Recover from network interruptions

The viewer keeps the selected Mac and retries until it can establish a new authenticated stream. A maximum 10-second delay limits steady-state requests on a weak network. Each device check has its own timeout. The open tab can wake a pending retry on an online event. Neither refreshes nor dropped links extend the email session. The browser may suspend timers in the background.

Remote input, microphone audio and screen capture stop on transport loss. Discarding previous commands avoids sending an old click or text into a new window. A Mac that relocks requires a fresh unlock. An explicit stop, unlink or sign-out takes precedence over retries.

### Optional remote unlock

[Apple Screen Sharing](https://support.apple.com/guide/mac-help/mh11848/mac) authenticates the sharing connection separately from the macOS lock screen. [Apple documents the account prompt](https://support.apple.com/guide/mac-help/share-the-screen-of-another-mac-mh14066/mac). A successful first sign-in can still leave a locked console. Saving or replaying the password would expose an account secret and could type it into the wrong window.

The owner prepares a shared connection in the Mac menu before leaving. A one-shot local process authenticates with Apple's service using the pinned noVNC modules. Only the open connection survives. No viewer can initiate that preparation. **Connect** opens the existing lock screen. The browser forwards only the keystrokes the user chooses to enter. One preparation serves one remote unlock. Losing that connection requires preparing again locally. This is experimental because macOS can end an idle connection or lock the console on disconnect.

In a test on macOS 27.2.1, the system accepted the password and locked the screen again about 0.2 seconds after Screen Sharing disconnected. This can vary by machine. On unlock, Dive closes the browser's VNC input and display channel. It keeps the local connection open until the stream ends. The hub reserves the same viewer socket and requires acknowledgment within ten seconds. The new stream uses fresh keys. This preserves the system lock policy.

Remote unlock is off by default. Keep VNC private and leave generic VNC passwords disabled. [Apple documents the risks of third-party VNC clients](https://support.apple.com/guide/remote-desktop/apde0dd523e/mac). Dive encrypts the channel between the browser and agent, but a compromised site can read fields as you type. Keeping the display awake is an independent preference. With both options enabled, the Mac can let its locked display sleep while waiting for sign-in. Dive cannot restore a session after a reboot or unlock FileVault. Skydive must be listening on the Mac for voice interaction.

### Minimal retained state

A signed-in browser still needs to find the right Mac after a network change. The Mac holds an opaque service-bound link key. A hub can recognize a returning agent using one deployment secret without writing account records. The displayed label, presence, quotas, OTPs, sessions and revocations are process-local. Losing a label is preferable to persisting the computer name. A short identifier distinguishes returning Macs. The [security guide](../SECURITY.md#link-keys-and-revocation) covers the effect of restarts on offline revocations.

## Transport and identity

The viewer and Mac must reach the same hub. Each Mac maintains an outbound connection. The hub checks account ownership and availability. The WebSocket carries encrypted signaling. The default stream uses WebRTC without TURN. Cloud viewers automatically use encrypted WebSocket Relay if direct setup fails.

The [architecture](../ARCHITECTURE.md) explains the protocol and its trust boundaries. Security depends on the mailbox, HTTPS provider, server delivering the JavaScript and both endpoints. Anyone with a signed-in browser can start a stream. Code lifetime and single-use rules follow OWASP guidance on [temporary codes](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) and [sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

## Hosting

A [Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) provides a temporary address that changes on restart. In one vehicle test, the browser showed `ERR_CONNECTION_REFUSED` while the temporary site remained reachable from another network. The failure occurred before the form loaded. The observation alone cannot identify the cause.

Cloud uses a stable domain. Self-hosted setups can use a [tunnel with custom DNS](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/) or a local HTTPS proxy. The service checks the host, browser origin and scheme supplied by the trusted edge. Keep the Mac’s private port off the internet. The [self-hosting guide](SELF_HOSTING.md) describes each configuration.

## Inspiration and licensing

[Pocketdive](https://github.com/Samraaj/Pocketdive/tree/8ed41e5) inspired the browser workflow. The app, implementation and account protocol are independent. Tesla Dive uses [GPL-3.0-only](../LICENSE).
