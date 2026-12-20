#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Exercise the exact disk image, including its Applications link, on isolated port 14870.
set -eu
image=${1:-artifacts/Tesla Dive.dmg}
hdiutil verify -quiet "$image"
mount=$(mktemp -d "$PWD/artifacts/test-dmg-XXXXXXXX")
trap 'hdiutil detach -quiet "$mount" && rmdir "$mount"' EXIT
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image"
test "$(readlink "$mount/Applications")" = /Applications
test -z "$(find "$mount" \( -iname '*.pkg' -o -iname '*.driver' -o -iname '*blackhole*' \) -print)"
app="$mount/Tesla Dive.app"
node="$app/Contents/Helpers/node"
test -s "$app/Contents/Resources/Node-LICENSE.txt"
codesign --verify --deep --strict "$app"
codesign --verify --strict "$node"
for executable in "$node" "$app/Contents/MacOS/TeslaDive"; do
  if [ "$executable" = "$node" ] || [ "${DIVE_SIGN_IDENTITY:--}" != - ]; then
    codesign -dv --verbose=4 "$executable" 2>&1 | grep -q 'flags=.*runtime)'
  fi
  if otool -L "$executable" | grep -E '/opt/homebrew/|/usr/local/'; then exit 1; fi
done
if [ "${DIVE_SIGN_IDENTITY:--}" != - ]; then
  framework="$app/Contents/Frameworks/Sparkle.framework"
  for file in "$node" "$app" "$image" "$framework" "$framework/Autoupdate" \
    "$framework/Updater.app" "$framework"/XPCServices/*.xpc; do
    codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$file"
    codesign -dv --verbose=4 "$file" 2>&1 | grep -q '^Timestamp='
  done
fi
env -i PATH=/usr/bin:/bin "$node" -e '
  if (process.version !== "v24.24.0") process.exit(1)
  console.log("Embedded Node", process.version, process.arch)
'
env -i PATH=/usr/bin:/bin HOME="$HOME" npm_node_execpath=/usr/bin/false \
  "$app/Contents/MacOS/TeslaDive" --verify-local
