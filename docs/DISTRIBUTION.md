# One Mac app, two hosting choices

A matching release consists of a Mac disk image, the source ZIP, BUILD.txt and SHA256SUMS. Use the files from the same release and architecture. The source includes the Swift app, hub, dashboard at `/app`, viewer at `/stream`, tests and packaging scripts. The marketing website, commercial integrations, live deployment settings, accounts and signing keys are separate. Self-hosting requires none of those private files.

## Install the released app

Use the signed, notarized DMG for your Mac. Drag Tesla Dive to Applications and open it there. The app embeds Node. You don't need to compile, sign a package or run a database to connect to Cloud.

For a separate [self-hosted hub](SELF_HOSTING.md), quit the app and create the agent configuration once on the Mac. These steps assume the standard Applications location. If the file already exists, edit it without deleting other settings.

```sh
dir="$HOME/Library/Application Support/Tesla Dive"
mkdir -p "$dir"
chmod 700 "$dir"
(umask 077 && set -C && printf '%s\n' 'DIVE_SERVER_URL=https://dive.example.com' > "$dir/.env")
open -a "Tesla Dive" --args --connect
```

Replace the example origin first. Keep the server mail credentials and deployment key off the agent. You can also select **Connect to My Server** in the menu. Open your hub in a browser on that Mac to pair. A Cloud pairing does not transfer to another server. Hosting your hub changes the service address. The official app still uses the project's software update feed.

## Verify a download

Get the checksum file from the release publisher. In a directory containing the four files, run the following, substituting your actual DMG filename.

```sh
shasum -a 256 -c SHA256SUMS
cat BUILD.txt
unzip -z *-source.zip
image=Tesla-Dive-0.2.18-arm64.dmg
codesign --verify --strict --verbose=2 "$image"
spctl --assess --type open --context context:primary-signature -v "$image"
```

Check that the ZIP comment matches the commit in BUILD.txt and the reviewed release tag. Checksums detect mismatched files. Verify the publisher independently before running an installer. Local test images are ad hoc and are never public downloads.

## Build from the ZIP

Extract the ZIP, enter `tesladive` and follow the [Mac prerequisites](../README.md). Install Google Chrome for the dashboard tests. Git is only needed for repository checks and preparing releases.

```sh
npm ci --ignore-scripts
npm ci --prefix dashboard --ignore-scripts
npm run test:server
npm run build:dashboard
npm test --prefix dashboard
sh mac/package.sh
npm run check:bundle
```

Find the development DMG in `artifacts/`. The packaging test mounts the disk image and verifies the embedded runtime. Expect different hashes for local builds because of signing, timestamps and build tools. See [Mac packaging](../mac/Distribution.md) and the [release procedure](../RELEASING.md).
