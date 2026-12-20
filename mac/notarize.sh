#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
: "${DIVE_NOTARY_PROFILE:?Provide the name of an existing notarytool keychain profile}"
image="artifacts/Tesla Dive.dmg"
codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$image"
xcrun notarytool submit "$image" --keychain-profile "$DIVE_NOTARY_PROFILE" --wait --output-format json > artifacts/notary-result.json
test "$(plutil -extract status raw artifacts/notary-result.json)" = Accepted || {
  echo "Notarization was not accepted. Check the submission status before distribution." >&2
  exit 1
}
xcrun stapler staple "$image"
xcrun stapler validate "$image"
spctl --assess --type open --context context:primary-signature -v "$image"
sh mac/Tests/Standalone.sh "$image"
