#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Use the same reproducible crate metadata and source paths as the npm build.
revision=$(rustc -Vv | awk '/^commit-hash:/ {print $2}')
stdlib="$(rustc --print sysroot)/lib/rustlib/src/rust"
RUSTC_WRAPPER="$PWD/../../runtime/npm-rustc.sh" \
RUSTFLAGS="--remap-path-prefix=$stdlib=/rustc/$revision" \
cargo build --manifest-path ../../runtime/Cargo.toml --locked --no-default-features --release --target wasm32-unknown-unknown
wasm-bindgen ../../runtime/target/wasm32-unknown-unknown/release/turn_probe.wasm --target web --no-typescript --out-dir . --out-name turn
