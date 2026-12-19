#!/bin/sh
set -eu
cd "$(dirname "$0")"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
sh build.sh "$out"
node test.mjs "$out"
if [ "$#" -gt 0 ]; then
  host="$PWD/test.mjs"
  (cd "$1" && node ../test/native/check.mjs WasmSDK node "$host" "$out" --replay)
fi
