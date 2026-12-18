#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo build --manifest-path ../../runtime/Cargo.toml --locked --no-default-features --release --target wasm32-unknown-unknown
wasm-bindgen ../../runtime/target/wasm32-unknown-unknown/release/turn_probe.wasm --target web --no-typescript --out-dir . --out-name turn
