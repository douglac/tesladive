# Use Tesla Dive from a browser

[Overview](../README.md) · [Self-hosting](SELF_HOSTING.md) · [Privacy](../PRIVACY.md) · [Security](../SECURITY.md)

## 1. Start the Mac app

For a packaged release, follow [Install the released app](DISTRIBUTION.md#install-the-released-app) and proceed to step 2. To build from source, install Git, Apple Command Line Tools, Node.js 22.14 or later and npm on a Mac running macOS 14 or later. From the root of a reviewed checkout or extracted source ZIP, run these commands.

```sh
npm ci --omit=dev --ignore-scripts
npm ci --prefix dashboard --ignore-scripts
npm run build
npm run cloud
```

Tesla Dive Cloud uses [dive.stateroom.build](https://dive.stateroom.build/). It provides sign-in and connection negotiation. You can use it without a Resend key or tunnel. The preview has shared email limits. The app includes Node. For the full menu of startup options, use `npm start` or launch `artifacts/Tesla Dive.app`.

## 2. Link the Mac once

1. Choose **Dive → Sign In and Link This Mac**. If **Allow Screen Recording** appears, grant permission in System Settings and restart the app if macOS asks.
2. Sign in with your email address and the six-digit code. Each code works once and expires in five minutes.
3. Choose **Pair this Mac** (or **Pair another Mac** if one is already listed). In the local window, verify the account, name the Mac and select **Link Mac**. If the Mac is already listed as **Available**, skip this step.
4. Leave Dive running and keep the Mac awake and physically secure. Close private windows and hide notifications before sharing.

**By default anyone signed in to your Dive account can start a stream from an available Mac.** Protect your inbox and enable two-factor authentication in the dashboard. If enabled, enter an authenticator code after the email code. For additional protection, set a unique **Computer Password** in Dive settings on the Mac and enter it in the viewer when prompted. An unlocked session is also accessible to people near the Mac.

## 3. Connect from the Tesla or a phone

1. With the car parked, open [dive.stateroom.build](https://dive.stateroom.build/) or your own server in the browser.
2. Sign in with the same email and a new code. Under **My computers**, tap **Connect** beside your Mac. If you see **Mac locked**, see [Remote unlock](#remote-unlock).
3. Expand the viewer toolbar. The magnifier zooms in, the corners toggle full screen where supported, and the speaker controls Mac audio.
4. Tap the red phone to end the session. Choose **Sign out** on a shared browser.

## Use one desktop during a session

1. End any active session. On the Mac, open **Dive → Settings → Display**. Single Display Mode is off by default.
2. Choose **Allow from viewer toolbar** for manual control or **Start automatically** to mirror at the start of each connection. Anyone signed in with access to this Mac can toggle the layout while the feature is enabled.
3. Choose a display or leave **Automatic** selected to prefer the built-in display, then the smallest active desktop by pixel area. For resolution, choose **Automatic**, **1080p** or **720p**. Dive requests the closest compatible display mode. Click **Save**.
4. In the viewer, expand the toolbar and tap the monitor icon to mirror or restore. A blue monitor indicates mirroring. The four-square button opens Mission Control separately.

**All mirrored screens stay on and show the same desktop.** Avoid mirroring where someone else can see a private screen. Dive leaves an existing mirror set alone. The button is hidden with only one usable display. A full-screen app or unsupported monitor combination can prevent the change. macOS restores its display configuration when the temporary session ends. Individual windows may remain in different positions.

## Click on the Mac

1. On the Mac, enable **Dive → Allow Remote Clicks** only if you trust everyone with access to the linked account. This setting is off by default. For a Mac that is already unlocked, use **Dive → Allow Clicks Without VNC…** if offered. Give Tesla Dive permission in **System Settings → Privacy & Security → Accessibility**.
2. Choose **Connect**. After a remote unlock, clicks can use the same local Screen Sharing session on a single matching display. An orange pointer stays visible even when the controls fold away. Tap the pointer to pause or resume clicks. A crossed-out pointer means view only. Tap it for setup help if necessary.
3. Try a harmless target such as a window title bar. Tap once and wait for the picture to update. The ring turns green when the Mac sends the click. Pinching, panning, tapping black bars or closing chat does not click on the Mac.
4. At normal zoom, swipe to scroll or use a mouse wheel. Hold for half a second until the ring appears, then drag and release to move an item. The Mac performs the whole drag on release. In zoom mode, swiping pans the enlarged picture locally.
5. Turn off **Allow Remote Clicks** on the Mac to revoke click access. The viewer switch applies only to that browser session.

## Type on the Mac

1. In the Mac menu, turn on **Allow Remote Clicks** and **Allow Remote Typing**. Give Tesla Dive **Accessibility** permission, including after a remote unlock.
2. With the pointer orange, tap inside a blank, editable note in the picture. Wait for **Type on Mac** and the keyboard. On a touch screen, Dive provides compact keys if it cannot detect the system keyboard.
3. Type a short word. Each edit goes straight to the Mac. Enter can submit a form. Tap the down arrow to finish. To revoke typing, turn off **Allow Remote Typing** on the Mac.

If no field appears, check both permissions and try a standard text box. Password controls and some custom editors cannot be used this way. The Mac sign-in screen has its own separate input.

## Keep the Mac awake

Enable **Dive → Keep Display Awake While Dive Is Running** to prevent idle sleep between sessions. The preference is local and off by default. Disable it or quit Dive to release the request. Expect increased battery use. Closing the lid, manual locks and macOS security policies can still interrupt access.

## Remote unlock

The public service requires the Mac to be unlocked. The following instructions apply to self-hosted installations with the login relay enabled.

Before leaving the Mac, enable [Screen Sharing](https://support.apple.com/guide/mac-help/mh11848/mac) in **System Settings → General → Sharing**. Restrict access to your account. Leave generic VNC passwords disabled. Grant Dive screen recording permission and select **Dive → Allow Remote Unlock via VNC (Experimental)**. With both menu options enabled, the system can stay awake while the locked display sleeps.

1. While you are at the unlocked Mac, choose **Dive → Prepare Remote Unlock…**. Confirm your local password on the Mac. Wait for **🔐 Dive · Ready** and then lock the Mac. The menu offers **Cancel Remote Unlock** while the connection is waiting.
2. In a trusted browser, verify the HTTPS address, sign in with your email code and tap **Connect**. You should see the Mac lock screen directly. There is no separate Mac account form on the site.
3. If macOS asks for a password, tap its field in the picture. Use the masked field below the image if the on-screen keyboard stays closed. Type once and tap **Enter**. Dots count keystrokes sent. The field clears immediately after each edit.
4. The stream starts in the same tab with the microphone off. [Remote clicks](#click-on-the-mac) and typing depend on separate permissions. **Cancel** stops the unlock. **End session** closes the stream and its local Screen Sharing connection.

The preparation lasts for one connection. If you see a disabled **Connect** button, the Mac needs local preparation or a trusted way to unlock it. After a disconnect, the browser can retry the stream while your Dive account is signed in. It cannot retype a password or recreate the prepared connection. The Mac can relock when Screen Sharing closes.

The lock screen has a two-minute limit and three starts per five minutes, including cancellations. Apple authentication accepts up to 63 UTF-8 bytes each for the Mac username and password. Keep the Mac awake with your account signed in. A restart or FileVault startup requires local access. Read the [security notes](../SECURITY.md).

If you already have a trusted private network and Screen Sharing client, you can also unlock your Mac from a phone. Use the same private network or your existing VPN, the Mac’s private address and port 5900. Select Mac account authentication, for example **macOS sign on** in [Mocha VNC for iPhone](https://www.mochasoft.dk/iphone_vnc_help2/started.htm). Sign in to the existing session and return to Dive. Never publish port 5900 or add it to the Dive tunnel.

## Voice and chat

For voice, install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) on the Mac and choose **Dive → Set Up Skydive Voice**. This changes the default input. Keep your speakers or headphones selected for output. Start [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) and make sure it is listening to the virtual input.

Tap the microphone and allow access. The orange microphone stays visible when the controls collapse. Tap again to mute. Other apps using the same input can hear you too. Stop listening before choosing **Restore Previous Audio Input**.

Use **Chat** to exchange messages with someone using **Dive → Open Chat** on the Mac. Chat messages go to that person.

## Run your own server

Run `npm run configure` to create a private `.env` without replacing an existing file. Only the hub needs a sending key in `RESEND_API_KEY` and a verified sender in `RESEND_FROM`. Use `DIVE_EMAILS` to restrict recipients. Keep file permissions at 600.

| Setup | How to start |
| --- | --- |
| One Mac | Run `npm run mac` and open `http://127.0.0.1:4765/` in another browser on the same Mac. |
| Temporary internet test | Install cloudflared, run `npm run quick` and choose **Copy Address**. The public URL changes on restart. |
| Own domain on this Mac | Set `DIVE_SERVER_URL` to your HTTPS origin without a trailing slash. Proxy port 4766 and run `npm run self-host`. |
| Separate server | Run `npm run server` on the configured server. On each Mac, set only `DIVE_SERVER_URL` and run `npm run connect`. |

Keep port 4765 private. See the [self-hosting guide](SELF_HOSTING.md) for HTTPS with Cloudflare or Caddy. Unlink the Mac on the old service before switching providers.

## Troubleshooting

- **Missing code** — Check the address, spam folder and resend timer. Use the most recent code in the browser that requested it. Include leading zeros.
- **No computers listed** — Check the email and server on both devices. Link the computer on the Mac itself, with the app running and the local pop-up allowed.
- **Reconnecting…** — Leave the tab open. Dive keeps trying until you cancel, access ends or the same Mac is available. If it locks, choose **Unlock Mac** when available. Sign in again if requested. Once the picture returns, tap the microphone again to resume voice. Look for **WebRTC · E2EE** in Chat. If direct setup fails or takes longer than four seconds on Tesla Dive Cloud, Dive automatically switches to **Relay · E2EE** through the server. Version 0.2.10 keeps the same authenticated session. Version 0.2.9 may prompt again for the computer password. Update the Mac app and reload the browser after upgrading. See [browser support](DECISIONS.md) and [test measurements](TESTS.md).
- **Lost or shared device** — Choose **Sign out everywhere** to stop streams for the account. To revoke a Mac, use the remove button next to its name or choose **Dive → Unlink This Mac**. Browser sessions last up to 12 hours. Restarting the server signs browsers out while retaining device links.

Tesla Dive is licensed under [GPL-3.0-only](../LICENSE) and is independent of Tesla and OpenAI.
