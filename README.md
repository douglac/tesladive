# Tesla Dive

Stream your Mac’s main display and system audio to a browser. Start in view-only mode or grant permission on the Mac to click, scroll and type. No browser extension is required. **Use in a vehicle only while safely parked.**

[Install](#install-on-macos) · [Connect](#link-and-connect) · [Self-host](docs/SELF_HOSTING.md) · [My Cars](docs/MY_CARS.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Contribute](CONTRIBUTING.md)

![My computers in the Mac app’s web dashboard with a sample MacBook Pro ready to connect](docs/images/dashboard-computers.png)

Sign in, pair your Mac once and select **Connect**. The dashboard above comes from the packaged app running in Chrome with a simulated account. The viewer below uses a synthetic video feed. Vehicle firmware may limit audio, microphone access or full screen.

| View the stream and control audio | Type with the on-screen keyboard |
| --- | --- |
| ![Streaming test pattern and viewer toolbar](docs/images/viewer.png) | ![Remote keyboard open over a synthetic text field](docs/images/remote-keyboard.png) |

## Install on macOS

**From a release** — Use macOS 14 or later. When a signed DMG is available for your architecture, [verify the download](docs/DISTRIBUTION.md), drag Tesla Dive to Applications and open it there. The app includes Node.js. Continue with [Link and connect](#link-and-connect).

**From source** — Follow the [build steps](#build-the-mac-app) below. To host your own dashboard and hub, use the [self-hosting guide](docs/SELF_HOSTING.md). The marketing site is optional.

## Choose where to connect

| | Tesla Dive Cloud | Self-hosted |
| --- | --- | --- |
| Start on the Mac | `npm run cloud` | `npm run quick` or `npm run self-host` |
| Address | [dive.stateroom.build](https://dive.stateroom.build/) | Your tunnel or HTTPS domain |
| Hub operator | Tesla Dive | You |
| What you configure | Your email and screen recording permission | Your own Resend sender and HTTPS connection |

Cloud is a preview with shared mail quotas. It requires no API key or tunnel on your Mac. The [self-hosting guide](docs/SELF_HOSTING.md) also covers a separate server on Linux or macOS, connecting extra Macs, and a loopback-only setup.

## Build the Mac app

You need macOS 14 or later, Apple Command Line Tools, Node.js 22.14 or later, npm and Git. Node and npm prepare the build. The finished Mac app embeds its own runtime. No Xcode project, Apple developer account or paid TURN service is required for a local build. From the root of a reviewed checkout or extracted source ZIP, run the following commands.

```sh
npm ci --omit=dev --ignore-scripts
npm ci --prefix dashboard --ignore-scripts
npm run build
npm run cloud
```

The last command starts the menu app with Cloud selected. For the full mode menu, use `npm start` or launch `artifacts/Tesla Dive.app`. A local build has an ad hoc signature. There is no notarized binary release in this repository.

## Link and connect

| Sign in with your email | Pair your first Mac |
| --- | --- |
| ![Sign-in form with an empty email field](docs/images/dashboard-sign-in.png) | ![My computers with the Pair this Mac button](docs/images/pair-this-mac.png) |

1. On the Mac, open **Dive → Sign In and Link This Mac**. Sign in using the six-digit email code. Allow screen recording in System Settings when prompted.
2. Choose **Pair this Mac** (or **Pair another Mac** if one is already listed). In the local window, verify the account, name your Mac and choose **Link Mac**. Leave the app running and the Mac awake, unlocked and physically secure.
3. On the other browser, visit the same site. Request a fresh code for the same address. Choose **Connect** next to an available computer.
4. Open the viewer toolbar for zoom, full screen, audio, voice and chat. Controls fold away after six seconds. The red phone ends the stream. On a shared browser, select **Sign out** when you finish.

**By default, a signed-in browser can start a stream without further approval on the Mac.** Protect your inbox. If you enable two-factor authentication, enter the authenticator code after the email code. To require a separate password for each connection, choose **Settings → Computer Password…** on the Mac. Use a unique password of 12–128 characters. Keep your macOS password separate.

The main display may contain private windows or notifications. To revoke future access, use **Dive → Unlink This Mac** or use the remove button next to the computer in the dashboard.

The hub keeps the account directory, sessions and rate limits in memory. The Mac stores one opaque, revocable link key. It renews while connected. If the key expires while the Mac is offline, link again. A restart clears custom names on the hub. A returning Mac can appear as **Mac** followed by a short ID. See [data handling](PRIVACY.md) and the [upgrade guide](docs/SELF_HOSTING.md#state-migration-and-recovery).

## Connection and fallback

**Direct streaming requires WebRTC on both devices.** Update the Mac app and reload the viewer together. With version 0.2.17 you can choose Connect via Relay after 30 seconds or wait up to 60 seconds for WebRTC. If WebRTC fails or the wait expires on Tesla Dive Cloud, the viewer automatically switches to encrypted Relay through the hub. Use Mac version 0.2.10 or later for a seamless switch. Each new selection starts with WebRTC. With Mac 0.2.15 or newer, Relay keeps streaming during background WebRTC retries. In Chat, expand the connection statistics to see local diagnostics. The hub stays connected for access checks and revocation. Tesla Dive Cloud requires Mac version 0.2.8 or later and an unlocked console. Self-hosted hubs can still offer lock-screen sign-in over a separate encrypted connection.

## Single Display Mode

On a Mac using multiple extended displays, open **Dive → Settings → Display** while disconnected. You can enable temporary mirroring from the viewer toolbar or start it automatically. External displays remain visible. See [display settings and restoration](docs/QUICKSTART.md#use-one-desktop-during-a-session).

## Tap to click

Choose **Dive → Allow Remote Clicks** on a trusted Mac. The setting is off by default. **Anyone who can start a stream can then click, scroll and drag on that Mac.** When connecting to an already unlocked Mac, choose **Allow Clicks Without VNC…** if offered and grant Accessibility access. A session started from a prepared lock screen can use its existing Screen Sharing connection on a single matching display.

An **orange pointer** means one tap on the picture sends one left click. At normal zoom, swipe or use the mouse wheel to scroll. To drag an item, hold for half a second until the orange ring appears, move to the destination and release. The Mac performs the drag on release. Tap the pointer to switch to view only. A green ring means the Mac sent the click. Check the resulting screen before repeating an action. Use the magnifier and drag to pan locally for small targets. To revoke permission for all viewers, turn off **Allow Remote Clicks** on the Mac.

## Type in a Mac text field

Enable **Allow Remote Clicks** and **Allow Remote Typing** in the Dive menu. Both are off by default. Grant Tesla Dive **Accessibility** access in System Settings, even if clicks already work through Screen Sharing. **Anyone who can start a stream can then edit text and press Enter in supported fields.**

Tap a regular text field in the picture. When the Mac confirms that the field has focus, the browser opens **Type on Mac**. On a touch screen, Dive offers compact keys if the system keyboard stays hidden. Text goes straight to the Mac. Use the down arrow to dismiss the keys. Password fields reported as secure by macOS and apps that do not expose editable controls are excluded. Use **Chat** to send a message without typing into the foreground app.

## If the network drops

Leave the tab open. **Reconnecting…** retries the selected Mac indefinitely while your sign-in is valid. The delay between attempts grows to at most 10 seconds. When sharing resumes, check the screen before repeating an action. Dive clears the previous picture and chat, discards pending input and leaves the microphone off.

If macOS locked again, select **Connect** when available or unlock it locally. If your email session expires, sign in again. **Cancel** stops retries. Closing the tab, signing out, ending the stream deliberately or unlinking the computer also stops automatic recovery.

## Keep the Mac available

On a physically secure Mac, enable **Dive → Keep Display Awake While Dive Is Running** before leaving. The setting is local, remembered on this Mac and off by default. While the service is running, it asks macOS to keep the unlocked display and system awake even between streams. Turning it off or quitting releases the request. Expect increased battery use.

It cannot unlock an existing session. Manual locks, lid closure and system security policies still apply. If the viewer shows **Mac locked**, unlock the existing session through a trusted login method and wait for **Available**. You do not need to unlink or store the Mac password in Dive.

If you are away and already use [macOS Screen Sharing](https://support.apple.com/guide/mac-help/mh11848/mac), connect from your phone through a trusted private network. Use a client with Mac account authentication, select the existing session and sign in there. Keep VNC off the public internet. Dive does not change macOS sharing permissions.

### Optional browser unlock (experimental)

This feature is only available on self-hosted hubs that allow the encrypted login relay.

On a trusted Mac, restrict [Screen Sharing](https://support.apple.com/guide/mac-help/mh11848/mac) to your user, grant Dive screen recording permission, then select **Dive → Allow Remote Unlock via VNC (Experimental)**. This is off by default. Keep the Mac awake and its existing session signed in. When both menu options are on, Dive asks the system to stay awake while locked and lets the display sleep.

1. Before leaving the Mac, choose **Dive → Prepare Remote Unlock…**. Enter your password in the native Mac dialog. Wait for **🔐 Dive · Ready**, then lock the Mac. **Cancel Remote Unlock** closes the preparation.
2. In a trusted browser, sign in to Dive by email and tap **Connect**. The Mac lock screen opens directly. If macOS asks for your password, tap its password field in the image, type below and tap **Enter**. The viewer forwards the keystrokes immediately.
3. When the Mac confirms the unlock, the same tab starts streaming with fresh keys and the microphone off. Tap the microphone to talk to Skydive.

Preparation authenticates one local Screen Sharing connection. The Mac password is never saved or replayed. A signed-in viewer can interact with the prepared lock screen, including any visible notifications. The browser and site still handle any keystrokes you enter. Read the [security trade-offs](SECURITY.md).

**End session** closes the stream and Screen Sharing. macOS may lock again. Prepare again on the Mac after the connection is consumed, canceled or lost. A lock-screen visit lasts up to two minutes, with three starts per five minutes per Mac. Dive cannot power on a Mac, start a signed-out session or unlock FileVault at startup.

## Voice and chat

The microphone starts off. For voice, install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) separately. Choose **Dive → Set Up Skydive Voice** to set the Mac's default input. Keep speakers or headphones as output. Start a listening session in [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) or another app that accepts that input. Allow microphone access after tapping the microphone in the viewer. Tap it again to mute.

Other apps using that input can hear the stream. Stop listening before restoring the previous input in Dive. Chat remains available without microphone access. **Dive → Open Chat** opens the conversation on the Mac.

## Develop and verify

```sh
npm ci --ignore-scripts
npm ci --prefix dashboard --ignore-scripts
npm run test:server
# On a Mac with Chrome installed
npm run verify
```

The standard tests use synthetic media, isolated ports and simulated mail. They never need a production key. Read the [architecture](ARCHITECTURE.md), [test results](docs/TESTS.md), [browser research](docs/DECISIONS.md) and [release checklist](RELEASING.md).

## License and credits

Tesla Dive is licensed under [GNU GPL version 3 only](LICENSE) (`GPL-3.0-only`). See [third-party notices](THIRD_PARTY.md). The workflow was inspired by [Pocketdive](https://github.com/Samraaj/Pocketdive). The implementation is independent. This project is not affiliated with Tesla or OpenAI.

[Release notes](CHANGELOG.md) · [Quick start](docs/QUICKSTART.md) · [Community guidelines](CODE_OF_CONDUCT.md) · [Branding](TRADEMARKS.md)
