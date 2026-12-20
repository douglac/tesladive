#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
file=$1
shift
identity=${DIVE_SIGN_IDENTITY:--}
if [ "$identity" = - ]; then
  codesign --force --sign - "$@" "$file"
else
  codesign --force --sign "$identity" --timestamp "$@" "$file"
  codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$file"
fi
codesign --verify --strict "$file"
