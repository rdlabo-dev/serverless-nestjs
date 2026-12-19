#!/bin/sh
set -eu
sdk=$(cd "$(dirname "$0")" && pwd)
target=$(mktemp -d "${TMPDIR:-/tmp}/agent-inside-rust.XXXXXXXX")
trap 'rm -rf "$target"' EXIT
trap 'exit 1' HUP INT TERM
export CARGO_TARGET_DIR="$target"
cargo fmt --manifest-path "$sdk/Cargo.toml" --check
cargo arc --manifest-path "$sdk/Cargo.toml" --include-tests --include-reexports check
cargo test --locked --manifest-path "$sdk/Cargo.toml"
cargo run --locked --manifest-path "$sdk/Cargo.toml" --example inventory
cargo clippy --locked --manifest-path "$sdk/Cargo.toml" --all-targets --no-deps -- -D warnings
if [ "$#" -gt 0 ]; then
    cd "$1"
    node ../test/native/check.mjs RustSDK "$target/debug/replay"
fi
