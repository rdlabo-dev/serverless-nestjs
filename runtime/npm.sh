#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p target
rustfmt --edition 2024 --check npm.rs
rustc --edition=2024 --test npm.rs -o target/npm-tests
target/npm-tests
# rust-src can make rustc embed local paths instead of the standard /rustc/<hash> prefix.
revision=$(rustc -Vv | awk '/^commit-hash:/ {print $2}')
stdlib="$(rustc --print sysroot)/lib/rustlib/src/rust"
# Keep dependencies built with the npm metadata wrapper separate from regular Wasm builds.
CARGO_TARGET_DIR="$PWD/target/npm" \
RUSTC_WRAPPER="$PWD/npm-rustc.sh" \
RUSTFLAGS="--remap-path-prefix=$stdlib=/rustc/$revision -C link-arg=-zstack-size=65536 -C opt-level=z -C panic=abort -C strip=symbols" \
  cargo rustc --crate-type=cdylib --locked --release --target wasm32-unknown-unknown --example npm
cp target/npm/wasm32-unknown-unknown/release/examples/npm.wasm target/turn.wasm
rustc --edition=2024 --cfg bindings npm.rs -o target/bindings
target/bindings > target/abi.ts
if [ "${1:-}" = --check ]; then
  cmp target/abi.ts ../sdk/typescript/core/src/loop/abi.ts
  cmp target/turn.wasm ../sdk/typescript/core/turn.wasm
else
  cp target/abi.ts ../sdk/typescript/core/src/loop/abi.ts
  install -m 644 target/turn.wasm ../sdk/typescript/core/turn.wasm
fi
