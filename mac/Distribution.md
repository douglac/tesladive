# Tesla Dive for Mac

The app runs on macOS 14 or later. Build on the target architecture. An Apple
Silicon build runs natively on Apple Silicon. Build the Intel image on Intel.
The standard cloud client includes its runtime. No system Node.js, package
manager, shell commands or separate downloads are needed by the user.
The optional server-operator tunnel modes still require cloudflared.

## Building and verifying

Run from the repository root with Xcode installed and the lockfile dependencies
prepared. The following commands are for maintainers only.

- `sh mac/build.sh` creates the app in `artifacts/Tesla Dive.app`.
- `npm run check:bundle` verifies the embedded executable and license without
  running the helper. Only the pinned helper may exceed the 16 MiB limit.
  Run `node --test mac/Tests/Bundle.test.js` for negative checks on disposable copies.
- `sh mac/package.sh` builds the app and checks the mounted, read-only DMG.
  With no signing identity this is an ad-hoc development build.
- `sh mac/Tests/Standalone.sh` checks the DMG again. It runs only a local
  verification service on port 14870 with a system-only PATH and a deliberately
  unusable external Node override. The test does not start a cloud connection.
- `node mac/Tests/Workflow.mjs` refreshes the offline walkthrough with the
  current app and a local browser fixture on port 14879.

For the runtime, the build downloads the native archive from the official Node.js
distribution. It checks the pinned SHA-256 even on cache hits and verifies the
upstream Developer ID before replacing the signature. The only extracted files
are the executable and the full license including third-party notices. For an
upgrade, verify the signed release checksums, update both architecture pins in
`mac/embed-node.sh`, check the minimum macOS version, and update the runtime
version assertion in `mac/Tests/Standalone.sh`. Refresh the layout, code size,
normalized SHA-256 and license digest in `mac/verify-runtime.js` from the
verified official binaries for both architectures. The executable digest covers
the bytes before the signature with the two __LINKEDIT lengths and the
LC_CODE_SIGNATURE length zeroed. Check the offsets with `otool -l` on upgrade.

## Private release

Set `DIVE_SIGN_IDENTITY` to the Developer ID Application identity and
`DIVE_NOTARY_PROFILE` to the name of an existing notarytool Keychain profile
before running `sh mac/package.sh`. Never place credentials in the repository.
The helper uses hardened runtime with JIT for V8. The Swift executable uses
hardened runtime without exceptions. The build signs inside out, including
the disk image, with secure timestamps.

If only the signing identity is available, the signed DMG remains a test
artifact. With a profile later available, `sh mac/notarize.sh` submits that
signed image to Apple, checks acceptance, staples the ticket to the DMG and
validates it. Distribute only the final verified DMG. These scripts do not
publish it.

## Updates from version 0.2

The Dive menu shows the version and build. Its submenu offers a manual check,
daily checks and automatic installation on quit. The updater stays off for
read-only disk images, attached helpers and automated service tests. An active
session defers update checks and relaunch. Version 0.1 requires a manual upgrade.

The build pins Sparkle 2.11.0 and verifies the archive before using its tools.
The private update key stays in the release Mac's Keychain under the Sparkle
account `local.tesladive.menu.updates`. Only its public key belongs in the app.
Keep the signing identity and update key consistent across releases.

1. Increment the numeric build and display version in `mac/Info.plist`.
2. Build, sign and notarize the DMG as above. Run `node mac/Tests/Updates.mjs`
   to check version selection and signature rejection using a local feed.
3. Run `sh mac/appcast.sh` on the release Mac. It checks the mounted image
   and stages a signed feed and versioned DMG in `artifacts/releases/<arch>/<build>`.
4. After release approval, serve the DMG first and then the unmodified
   `appcast.xml` under `https://downloads.tesladive.ai/mac/<arch>/` using
   `arm64` or `x86_64`. Keep prior archives available. Use short cache lifetimes
   for the feed and immutable caching for the versioned DMGs. Never upload
   the whole artifacts directory.

The scripts do not create a bucket, change DNS, or publish files.

## Optional voice setup in 0.2.2

The app and disk image contain no BlackHole installer, source archive or
driver. Before connecting, choose Set Up Skydive Voice. Dive checks Core
Audio and the HAL installation first. Only if missing, it fetches
[BlackHole 2ch 0.7.1](https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg)
directly from Existential Audio over HTTPS without redirects or a browser.
An offline Mac can still use Dive without voice.

The download must match the pinned length and SHA-256 in mac/VoiceSetup.swift,
pass pkgutil signature verification with the expected Developer ID Installer
and team Q5C99V536K, and pass Gatekeeper. A vendor package change requires
review and a new build. The temporary file is rechecked before opening.
Choose Install & Enable Voice to open Apple Installer and approve the
installation there. If a restart is required, reopen Dive and choose Use
BlackHole 2ch. Keep speakers or headphones selected for output.

Run `sh mac/Tests/VoiceSetup.sh` after building with internet access. It
exercises the real download, inspects the driver signature, architectures
and version, and tests consent and tamper checks with a simulated launch.
It never runs the installer or changes audio preferences. For a manual
test, use a clean Mac and go back during download, retry, then cancel in
Installer. On a Mac with the driver, confirm setup skips the download.

## Optional computer password

Deploy the hub and its matching web assets together before enabling protection
on upgraded Macs. Include computer-password.js in the server installation
and web/access.js in the viewer. Existing unprotected Macs use the original
protocol. An older hub or viewer cannot complete a protected request. Do
not downgrade a protected Mac to an agent that ignores the password file.

In the running Mac app, end any session and choose Dive → Settings. Enable
a unique 12–128 character password. Changing or removing it requires the
current password. The managed menu uses a separate loopback-only endpoint.
New requests are blocked while settings are open. The password does not
replace account authentication, linking approval or macOS sign-in.

The Mac stores a salted scrypt verifier and attempt timestamps in its private
.dive/access.key file. Preserve this file during upgrades. Five failed attempts
in five minutes block new attempts across connections, browser sessions and
agent restarts. A challenge expires after 90 seconds. A successful check
allows one channel, including its same-socket handoff after native unlock.
Reconnects require a new check. The hub forwards an encrypted response
using the existing ephemeral key exchange with an independent access context.
The browser and the site serving its JavaScript must be trusted. A local
administrator who can replace the app or its private storage is also trusted.
There is no network password reset or recovery by email.

Run `node --test --test-concurrency=1 test/computer-password.test.js test/unlock.test.js`
with Chrome installed for synthetic streaming and locked-screen checks.
