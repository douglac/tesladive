#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Prepare a versioned release and signed feed locally. Never upload from this script.
set -eu
image="artifacts/Tesla Dive.dmg"
account=local.tesladive.menu.updates
arch=$(uname -m)
prefix="https://downloads.tesladive.ai/mac/$arch/"
codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$image"
xcrun stapler validate "$image"
spctl --assess --type open --context context:primary-signature "$image"
stage=$(mktemp -d "$PWD/artifacts/feed-XXXXXXXX")
cleanup() {
  if [ -d "$stage/mount" ]; then hdiutil detach -quiet "$stage/mount" || return; fi
  rm -r "$stage"
}
trap cleanup EXIT
sh mac/sparkle.sh "$stage/sdk"
tools="$stage/sdk/bin"
mkdir "$stage/mount" "$stage/release"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$stage/mount" "$image"
app="$stage/mount/Tesla Dive.app"
codesign --verify --deep --strict "$app"
info="$app/Contents/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw "$info")" = local.tesladive.menu
test "$(plutil -extract SUFeedURL raw "$info")" = "${prefix}appcast.xml"
test "$(plutil -extract SURequireSignedFeed raw "$info")" = true
test "$(plutil -extract SUPublicEDKey raw "$info")" = "$("$tools/generate_keys" --account "$account" -p)"
build=$(plutil -extract CFBundleVersion raw "$info")
case "$build" in ''|*[!0-9]*) echo "Expected a numeric build" >&2; exit 1 ;; esac
out="artifacts/releases/$arch/$build"
test ! -e "$out" || { echo "Release already staged" >&2; exit 1; }
hdiutil detach -quiet "$stage/mount"
rmdir "$stage/mount"
archive="Tesla-Dive-$build-$arch.dmg"
cp "$image" "$stage/release/$archive"
"$tools/generate_appcast" --account "$account" --maximum-deltas 0 \
  --download-url-prefix "$prefix" "$stage/release"
feed="$stage/release/appcast.xml"
"$tools/sign_update" --account "$account" --verify "$feed"
grep -Fq "url=\"${prefix}$archive\"" "$feed"
grep -q 'sparkle:edSignature=' "$feed"
mkdir -p "artifacts/releases/$arch"
mv "$stage/release" "$out"
echo "Verified local release in $out"
