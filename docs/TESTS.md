# Testing Tesla Dive

The reference environment on December 19, 2026 used macOS, Node.js 26, Chrome 159, system WebKit and cloudflared. Automated streaming tests use synthetic images and audio. They require no access to the real desktop or physical microphone and send no keyboard or mouse input to the user’s Mac.

Headless Chrome streaming fixtures disable WebRtcHideLocalIpsWithMdns so isolated profiles can find each other without multicast DNS. This flag only applies to tests. A passing local run does not establish connectivity with default browser privacy settings, across networks or in a Tesla.

## Reproduce the checks

1. Follow the [contributor guide](../CONTRIBUTING.md) and run `npm ci --ignore-scripts`. For the server and account isolation checks, run `npm run test:server`. The tunnel configuration check skips if cloudflared is unavailable.
2. On a Mac with Chrome installed, run `npm run verify`. This builds the app, inspects the bundle, tests the menu on port 14870 and runs the full suite. Native media uses port 14879. The suite uses isolated test accounts, simulated email and local listeners.
3. To inspect macOS authorization and BlackHole selection, run `"artifacts/Tesla Dive.app/Contents/MacOS/TeslaDive" --check-setup`. This check leaves capture and audio routing untouched.
4. For an optional external check, set `DIVE_SERVER_URL` in the process and run `npm run check:domain`. It defaults to Cloud. It checks DNS, HTTPS and denial of access to private resources and unauthenticated WebSockets.

## Sign-in and linking

Headless Chrome signs in by email, links a computer in a local window and opens another browser session with the same email. The viewer selects that Mac and receives the picture without another local prompt. The HTTPS test uses a temporary certificate on loopback, inspects the protected cookie and restarts the server. A fresh code restores access after a valid Mac key repopulates the empty hub. The test checks that only the Mac key and its temporary TLS test files exist. [Migration tests](../test/upgrade.test.js) validate the old owner, reject conflicts and confirm that cleanup preserves configuration.

Tests cover invalid and reused codes, five-minute expiry, attempt limits, concurrent delivery, process-local quotas, delivery failures and single-use linking grants. A different account cannot open a connection even if it knows a Mac’s ID. A second viewer cannot interrupt the first. Tests also check tunnel isolation, another Mac on a separate port, revocation from each side, global sign-out, muting and private configuration files with fictitious values.

The interface checks cover English labels, accessibility text, the English email subject and both email bodies. The browser uses a native field for taps, individual digits, Enter and whole-code insertion. It filters letters and accepts corrections. A 375-pixel viewport check verifies that the submit button fits. The streaming tests check four viewport sizes from 320 × 500 to 1280 × 660, including collapsible controls, zoom and chat.

During development, the Stateroom browser displayed the public sign-in form. In an isolated test tab, a local instance accepted a simulated code, showed an empty computer list and signed out. A separate delivery check used a [Resend test address](https://resend.com/docs/dashboard/emails/send-test-emails). That check verified provider acceptance without accessing an inbox or measuring real delivery time.

## Remote clicks

The [touch tests](../test/browser.test.js) exercise the encrypted path with direct images, a missing WebRTC API and a forced channel closure. The streaming test checks that the WebSocket binary packet count stays constant during steady playback and chat. Relay benchmarks below describe earlier builds. A local run measured 47–49 ms from a Playwright tap to observing the simulated Mac's acknowledgment. These three samples include browser automation overhead. They do not measure an application responding on a real Mac or a vehicle network.

Tests check zoom and pan, black bars, chat dismissal, view only, permission changes and touch scrolling, wheel input, hold-to-drag, and rejection of stationary long presses, stale frames and repeated IDs. The [native adapter test](../test/RemoteClickTests.swift) inspects event objects in memory. The isolated menu test receives the click through WebKit and returns before calling the system. The [unlock test](../test/unlock.test.js) checks a tap against an in-memory Screen Sharing peer, including the exact position and move, press and release sequence. No test sends a click to a real desktop.

## Text input and network recovery

The [typing tests](../test/typing.test.js) check field identity, late replies, stale frames, input limits, protected fields and Unicode conversion. [Swift tests](../test/RemoteTypingTests.swift) inspect event objects in memory. The synthetic app recognizes one test rectangle and returns before Accessibility inspection or key posting. Touch tests cover automatic focus, composition, Backspace, Enter and the compact keyboard with and without a viewport change.

The [recovery tests](../test/reconnect.test.js) use a simulated clock for 3,605 failed probes over more than ten hours, then restore connectivity. They also exercise aborting a request, an unlinked Mac and a signed-out account. Browser integration tests sever loopback TCP sockets on the viewer, agent and host paths. They check a silent stream, a dropped stop notification, repeated outages, cancellation, relocking, and the absence of repeated text and clicks. The [background app test](../test/native.test.js) measures the time to the first new frame and checks that Mac sound resumes with the viewer microphone off.

In a separate local check, the Stateroom browser connected to the synthetic Mac app, displayed **Reconnecting…** after a TCP interruption and recovered in the same tab. Explicit stop and sign-out succeeded. Two headless loopback runs measured 1.05 and 1.06 seconds from socket loss to the first new frame. Real outage duration, server reachability and any required Mac unlock add to that delay. [Connector tests](../test/tunnel.test.js) simulate process failures without touching a running tunnel.

## Picture, audio and voice

The background menu app uses `--verify-stream` on port 14879. The native test source generates a moving rectangle and an audio signal. A muted browser decodes the image and receives nonzero PCM. An oscillator replaces the browser microphone. The app validates audio blocks in memory without sending them to BlackHole. The suite tests muting, reconnection, unlinking, two-way chat, denied screen access, a locked Mac, WebRTC, a missing WebRTC API and loss of the direct channel.

The viewer measures time from requesting a frame to drawing it on the canvas. This includes transport, processing and decoding. It excludes time before the request, physical display refresh and voice latency. The viewer targets about 12 fps with at most two outstanding requests. The Mac limits the long edge of a real screen image to 1600 pixels.

### Reference measurements

| Path with email sign-in | Synthetic source | Observed fps | Request to draw |
| --- | --- | ---: | ---: |
| Local WebRTC between browsers | JPEG 1280 × 720 | 11.7–11.8 | 10–20 ms |
| Local relay without WebRTC | JPEG 1280 × 720 | 11.6–11.7 | 7–15 ms |
| Relay after direct channel loss | JPEG 1280 × 720 | 11.7–11.8 | 7–8 ms |
| Local native app, WebKit and Chrome | JPEG 640 × 360 and audio | 12.0 | 3 ms |
| Native app through the dive.stateroom.build tunnel | JPEG 640 × 360 and audio | 9.8 | 155 ms |

Each browser scenario collected four samples of just over one second in each of two runs. Native results are spot measurements. Four voice blocks arrived 202–204 ms after microphone activation locally and 608 ms through the domain. These measure voice startup. The tunnel test used an isolated account and test source during development. Both endpoints ran on the same Mac. Real screens can require more bandwidth, and the tests exclude cellular networks and in-car hardware.

A subsequent 29-test run including sleep and lock checks passed without skips. WebRTC measured 11.6–11.8 fps at 10–16 ms, relay 11.5–11.7 fps at 7–10 ms and relay after direct channel loss 11.6–11.7 fps at 9–10 ms. The local native test measured 11.7 fps at 3 ms, with four voice blocks arriving in 204 ms.

The English interface build passed all 37 tests locally. WebRTC measured 11.6–11.8 fps at 11–19 ms. The relay measured 11.5–11.6 fps at 12 ms and 11.6–11.7 fps at 12–13 ms after direct channel loss. The local native test measured 12.0 fps at 3 ms, with four voice blocks arriving in 201 ms.

## Sleep and lock behavior

With remote unlock disabled, a linked and locked Mac has a disabled **Connect** button. After the simulated unlock, the list shows **Available** without another sign-in or new link. Capture starts only on a tap. Another lock stops the stream, clears the last image and preserves the device link.

The [display activity](../mac/DisplayActivity.swift) test uses an in-memory counter in place of power requests. It covers disabled preferences, service shutdown, lock, unlock, repeated calls, preference changes, quitting and the difference between keeping the display awake and keeping only the system awake. Lid closure, manual locking and system policies require hardware testing.

### Experimental browser unlock

The [browser unlock tests](../test/unlock.test.js) run the packaged noVNC library in Chrome. An in-memory RFB server simulates Screen Sharing with generated credentials and a 2 MiB, 1024 × 512 framebuffer. Cases cover integrated mode and a hub and agent running on separate ports. Only the simulator receives typed input. The microphone remains off after the switch to streaming.

A Swift test supplies generated fields through the same anonymous pipe as the menu, using a separate bundled helper and the synthetic service on port 14887. The synthetic peer verifies the local Apple login. Tests check that no frames are requested until the viewer connects, that browser-origin requests cannot prepare a session and that the helper stays silent. They cover failed sign-in, access by another account, excess attempts, lost menu contact, cancellation, expiry and revocation.

One test models macOS locking immediately when Screen Sharing closes. The viewer must reach the ordinary stream on the same WebSocket with a new channel. The local VNC connection discards screen data and accepts only separately authorized pointer gestures. Tests check cleanup on stop, local disconnect, browser exit and another lock. A second tab cannot take over during the switch. A missing acknowledgment times out before capture.

The mobile test checks that the account form is absent, the lock screen opens directly and tapping the image focuses the masked input. It checks the countdown, deletion, submission and cleanup. Smaller viewports simulate the space used by a keyboard. Check native keyboard behavior and lock policies on the actual device. A previous two-step flow was tested manually on a phone. The new preparation flow still needs a physical Mac and vehicle test. Never record credentials or share sign-in screenshots.

## Limits

Normal tests use no public domain. The controlled tunnel measurements above are historical. Chrome on a desktop cannot establish WebRTC, keyboard, audio or microphone support in a particular vehicle. The suite does not test real display capture, physical BlackHole routing or speech recognition in Skydive. In a parked vehicle, sign in with the same email and verify the picture, sound, a brief voice exchange and disconnection.
