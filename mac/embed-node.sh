#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Called from build.sh before signing the outer app. Pin downloads even on cache hits.
set -eu
contents=$1
version=v24.24.0
arch=$(uname -m)
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
case "$arch" in
  arm64) hash=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  x86_64) arch=x64; hash=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
  *) echo "Unsupported Mac architecture" >&2; exit 1 ;;
esac
name=node-$version-darwin-$arch
cache=artifacts/node-cache
mkdir -p "$cache" "$contents/Helpers"
archive=$cache/$name.tar.gz
scratch=$(mktemp -d artifacts/node-XXXXXXXX)
trap 'rm -r "$scratch"' EXIT
if [ ! -f "$archive" ]; then
  curl --fail --silent --show-error --location --proto '=https' --retry 3 \
    "https://nodejs.org/dist/$version/$name.tar.gz" -o "$scratch/download"
  echo "$hash  $scratch/download" | shasum -a 256 -c -
  mv "$scratch/download" "$archive"
fi
echo "$hash  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$scratch" "$name/bin/node" "$name/LICENSE"
node="$contents/Helpers/node"
mv "$scratch/$name/bin/node" "$node"
mv "$scratch/$name/LICENSE" "$contents/Resources/Node-LICENSE.txt"
codesign --verify --strict -R='anchor apple generic and certificate leaf[subject.OU] = "HX7739G8FX"' "$node"
if otool -L "$node" | tail -n +2 | grep -Ev '^[[:space:]]+/(System/Library/|usr/lib/)' ; then
  echo 'Node must only link system libraries.' >&2
  exit 1
fi
# Replace upstream development entitlements. Only V8 needs JIT.
sh mac/sign.sh "$node" --options runtime --identifier local.tesladive.menu.node --entitlements mac/Node.entitlements
test "$(env -i PATH=/usr/bin:/bin "$node" -p 'process.version+"-"+process.arch')" = "$version-$arch"
