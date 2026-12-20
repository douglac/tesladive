#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu

# Build a fresh tree so deleted resources and local settings cannot survive a rebuild.
NEXT_PUBLIC_DIVE_PREVIEW=0 npm run build:dashboard
mkdir -p artifacts
stage=$(mktemp -d artifacts/build-XXXXXXXX)
app="artifacts/Tesla Dive.app"
bundle="$stage/Tesla Dive.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
sh mac/embed-node.sh "$contents"
"$contents/Helpers/node" scripts/bundle.js "$contents/Resources/runtime"
cp fleet/catalog.json mac/Brand/tesla-dive.svg mac/Brand/cabin.webp "$contents/Resources/"
mkdir "$stage/Dive.iconset"
swift mac/Brand/Icon.swift "$stage/Dive.iconset"
iconutil -c icns "$stage/Dive.iconset" -o "$contents/Resources/Dive.icns"
sh mac/sparkle.sh "$stage/sdk"
framework="$contents/Frameworks/Sparkle.framework"
ditto "$stage/sdk/Sparkle.framework" "$framework"
cp "$stage/sdk/LICENSE" "$contents/Resources/Sparkle-LICENSE.txt"
version="$framework/Versions/B"
sh mac/sign.sh "$version/XPCServices/Installer.xpc" --options runtime
sh mac/sign.sh "$version/XPCServices/Downloader.xpc" --options runtime --preserve-metadata=entitlements
sh mac/sign.sh "$version/Autoupdate" --options runtime
sh mac/sign.sh "$version/Updater.app" --options runtime
sh mac/sign.sh "$framework" --options runtime
swiftc -target "$(uname -m)-apple-macos14.0" -file-prefix-map "$PWD"=. -debug-prefix-map "$PWD"=. \
  -F "$stage/sdk" -framework Sparkle -Xlinker -rpath -Xlinker @executable_path/../Frameworks \
  mac/*.swift -o "$contents/MacOS/TeslaDive"
cp mac/Info.plist "$contents/Info.plist"
plutil -insert SUFeedURL -string "https://downloads.tesladive.ai/mac/$(uname -m)/appcast.xml" "$contents/Info.plist"
if [ "${DIVE_SIGN_IDENTITY:--}" = - ]; then
  # Ad-hoc signatures have no team ID for matching the embedded framework.
  sh mac/sign.sh "$bundle"
else
  sh mac/sign.sh "$bundle" --options runtime
fi
codesign --verify --deep --strict "$bundle"
if [ -e "$app" ]; then
  mv "$app" "$stage/previous.app.backup"
fi
if ! mv "$bundle" "$app"; then
  if [ -d "$stage/previous.app.backup" ]; then mv "$stage/previous.app.backup" "$app"; fi
  exit 1
fi
"$app/Contents/Helpers/node" -e 'require("node:fs").rmSync(process.argv[1], {recursive:true})' "$stage"
