#!/bin/sh
set -eu
cd "$(dirname "$0")"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
sh build.sh "$out/dist"
cp example.mjs inventory.mjs "$out/"
test "$(node "$out/example.mjs")" = '12 bottles'
node "$out/inventory.mjs"
node test.mjs "$out/dist"
if [ "$#" -gt 0 ]; then
  host="$PWD/test.mjs"
  (cd "$1" && node ../test/native/check.mjs WasmSDK node "$host" "$out/dist" --replay)
fi
