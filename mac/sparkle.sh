#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Pin both the framework and the release tools to the same upstream archive.
set -eu
version=2.11.0
hash=34940e60a4f8a0b1c3bcbb8a6ecc15a0708b55d0b667e9a3bfc732df354bb89e
cache=artifacts/sparkle-cache
archive=$cache/Sparkle-$version.tar.xz
destination=$1
mkdir -p "$cache" "$destination"
if [ ! -f "$archive" ]; then
  download=$(mktemp "$cache/download-XXXXXXXX")
  curl --fail --silent --show-error --location --proto '=https' --retry 3 \
    "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$download"
  echo "$hash  $download" | shasum -a 256 -c -
  mv "$download" "$archive"
fi
echo "$hash  $archive" | shasum -a 256 -c -
tar -xf "$archive" -C "$destination" Sparkle.framework LICENSE bin
