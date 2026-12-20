#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
# Use an isolated project, a synthetic sender and a random loopback port.
tmp=$(mktemp -d)
project="dive-check-$$"
compose() {
  docker compose --project-directory "$tmp" -p "$project" -f "$tmp/compose.yaml" "$@"
}
trap 'compose down -v --rmi local; rm -r "$tmp"' EXIT
git archive "$(git write-tree)" | tar -x -C "$tmp"
node -e 'const fs=require("fs");const p=process.argv[1];fs.writeFileSync(p+"/.env",[
"RESEND_FROM=demo@example.com","DIVE_SERVER_URL=https://hub.example.com",
"RESEND_API_KEY=re_"+crypto.randomUUID(),"DIVE_LINK_KEY="+crypto.getRandomValues(Buffer.alloc(32)).toString("base64url")
].join("\n"),{mode:0o600})' "$tmp"
sed 's/127.0.0.1:4766:4766/127.0.0.1::4766/' compose.yaml > "$tmp/compose.yaml"
compose up -d --build
address=$(compose port hub 4766)
case "$address" in 127.0.0.1:*) ;; *) exit 1 ;; esac
request() {
  curl -fsS --retry 6 --retry-connrefused --retry-all-errors --retry-delay 1 \
    -H 'Host: hub.example.com' -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 192.0.2.1' "http://$address/$1"
}
request app > "$tmp/app.html"
grep -q 'Tesla Dive' "$tmp/app.html"
request stream > "$tmp/viewer.html"
grep -qi '<html' "$tmp/viewer.html"
compose exec -T hub sh -c 'test "$(id -u)" != 0 && test -w .dive && test ! -e .env'
