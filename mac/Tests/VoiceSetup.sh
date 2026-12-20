#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
app=${1:-artifacts/Tesla Dive.app}
test -d "$app"
test ! -e "$app/Contents/Resources/Voice"
test -z "$(find "$app" \( -iname '*.pkg' -o -iname '*.driver' -o -iname '*blackhole*' \) -print)"
stage=$(mktemp -d artifacts/voice-check-XXXXXXXX)
trap 'rm -r "$stage"' EXIT
swiftc -target "$(uname -m)-apple-macos14.0" mac/Voice.swift mac/VoiceSetup.swift mac/Tests/VoiceSetupTests.swift -o "$stage/test"
"$stage/test" "$PWD/$stage"
pkg="$stage/driver.pkg"
pkgutil --check-signature "$pkg" > "$stage/signature"
grep -Fq 'Developer ID Installer: Existential Audio Inc. (Q5C99V536K)' "$stage/signature"
spctl --assess --type install "$pkg"
pkgutil --expand-full "$pkg" "$stage/expanded"
driver="$stage/expanded/BlackHole.pkg/Payload/BlackHole2ch.driver"
codesign --verify --strict -R='anchor apple generic and certificate leaf[subject.OU] = "Q5C99V536K"' "$driver"
archs=$(lipo -archs "$driver/Contents/MacOS/BlackHole")
for arch in arm64 x86_64; do echo "$archs" | grep -qw "$arch"; done
test "$(plutil -extract CFBundleIdentifier raw "$driver/Contents/Info.plist")" = audio.existential.BlackHole2ch
test "$(plutil -extract CFBundleShortVersionString raw "$driver/Contents/Info.plist")" = 0.7.1
