#!/bin/sh
# Build a browser ESM entry point without npm, a bundler or the TypeScript SDK.
set -eu
cd "$(dirname "$0")"
out=${1:-"$PWD/dist"}
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
test "$(wasm-bindgen --version)" = 'wasm-bindgen 0.2.105'
cargo build --manifest-path ../../runtime/Cargo.toml --target-dir "$work" \
  --locked --release --no-default-features --lib --target wasm32-unknown-unknown
wasm-bindgen "$work/wasm32-unknown-unknown/release/turn_probe.wasm" --target web --out-dir "$out"
cp agent.mjs "$out/"
printf '%s\n' '{"type":"module","private":true}' > "$out/package.json"
