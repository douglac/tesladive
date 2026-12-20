#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
stage=$(mktemp -d artifacts/fleet-check-XXXXXXXX)
trap 'rm -r "$stage"' EXIT
swiftc -target "$(uname -m)-apple-macos14.0" mac/FleetAPI.swift mac/MyCars.swift mac/Tests/FleetTests.swift -o "$stage/test"
"$stage/test"
