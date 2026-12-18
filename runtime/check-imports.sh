#!/bin/sh
set -eu
cd "$(dirname "$0")"

# page.rs is shared by Python, Wasm and tests. Include mixed cfg(test) modules.
cargo arc --include-tests --include-reexports check

# cargo-arc follows the library target. The npm Wasm adapter is a separate
# crate root registered as a Cargo example, so expose it as a library too.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/Cargo.toml" <<EOF
[package]
name = "turn-npm"
version = "0.0.0"
edition = "2024"

[lib]
path = "$PWD/npm.rs"
EOF
cargo arc --manifest-path "$tmp/Cargo.toml" --include-tests --include-reexports check
