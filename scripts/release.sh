#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Build exactly the ZIP a recipient will receive. Never upload or move a tag.
set -eu
cd "$(dirname "$0")/.."
test -z "$(git status --porcelain)" || { echo "Commit or isolate changes first." >&2; exit 1; }
commit=$(git rev-parse HEAD)
version=$(plutil -extract CFBundleShortVersionString raw mac/Info.plist)
build=$(plutil -extract CFBundleVersion raw mac/Info.plist)
arch=$(uname -m)
case "${1:-}" in
  --local)
    unset DIVE_NOTARY_PROFILE DIVE_SIGN_IDENTITY
    name="$version-local-$(git rev-parse --short HEAD)" ;;
  --official)
    : "${DIVE_NOTARY_PROFILE:?Missing Apple notary profile}"
    : "${DIVE_SIGN_IDENTITY:?Missing signing identity}"
    test "$commit" = "$(git rev-parse "refs/tags/v$version^{commit}")"
    name="$version" ;;
  *) echo 'Use --local or --official' >&2; exit 2 ;;
esac
out="$PWD/artifacts/releases/$name-$arch"
test ! -e "$out" || { echo 'This release already exists.' >&2; exit 1; }
npm run check:source
mkdir -p artifacts/releases
tmp=$(mktemp -d "$PWD/artifacts/release-XXXXXXXX")
trap 'rm -r "$tmp"' EXIT
mkdir "$tmp/output"
zip="$tmp/output/Tesla-Dive-$name-source.zip"
git archive --format=zip --prefix=tesladive/ --output="$zip" "$commit"
unzip -q "$zip" -d "$tmp"
export DIVE_BUILD_COMMIT="$commit" NEXT_TELEMETRY_DISABLED=1
(
  cd "$tmp/tesladive"
  mkdir artifacts
  for cache in node-cache sparkle-cache; do
    if test -d "../../$cache"; then cp -R "../../$cache" artifacts/; fi
  done
  npm ci --ignore-scripts
  npm ci --prefix dashboard --ignore-scripts
  NEXT_PUBLIC_DIVE_PREVIEW=0 npm run build:dashboard
  npm test --prefix dashboard
  npm run test:server
  sh mac/package.sh
  npm run check:bundle
  mv "artifacts/Tesla Dive.dmg" "$tmp/output/Tesla-Dive-$name-$arch.dmg"
)
(
  cd "$tmp/output"
  printf '%s\n' "commit=$commit" "version=$version" "build=$build" "arch=$arch" "mode=$1" > BUILD.txt
  shasum -a 256 BUILD.txt *.zip *.dmg > SHA256SUMS
  shasum -a 256 -c SHA256SUMS
)
mkdir "$out"
mv "$tmp/output/"* "$out/"
echo "$out"
