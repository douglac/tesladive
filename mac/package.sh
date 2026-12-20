#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
if [ -n "${DIVE_NOTARY_PROFILE:-}" ] && [ "${DIVE_SIGN_IDENTITY:--}" = - ]; then
  echo "Notarization requires a Developer ID Application identity." >&2
  exit 1
fi
sh mac/build.sh
stage=$(mktemp -d artifacts/installer-XXXXXXXX)
trap 'rm -r "$stage"' EXIT
mkdir "$stage/disk"
ditto "artifacts/Tesla Dive.app" "$stage/disk/Tesla Dive.app"
ln -s /Applications "$stage/disk/Applications"
cp mac/Install.txt "$stage/disk/Install Tesla Dive.txt"
image="$stage/Tesla Dive.dmg"
hdiutil create -quiet -volname "Tesla Dive" -srcfolder "$stage/disk" -format UDZO "$image"
if [ "${DIVE_SIGN_IDENTITY:--}" != - ]; then
  sh mac/sign.sh "$image" --identifier local.tesladive.menu.disk
fi
sh mac/Tests/Standalone.sh "$image"
mv "$image" "artifacts/Tesla Dive.dmg"
if [ -n "${DIVE_NOTARY_PROFILE:-}" ]; then
  sh mac/notarize.sh
else
  echo "Local test image only. Notarization has not been requested."
fi
