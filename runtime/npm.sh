#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p target
rustfmt --edition 2021 --check npm.rs
rustc --edition=2021 --test npm.rs -o target/npm-tests
target/npm-tests
rustc --edition=2021 --target wasm32-unknown-unknown --crate-type cdylib -C opt-level=z -C panic=abort -C strip=symbols -C link-arg=-zstack-size=32768 npm.rs -o target/turn.wasm
rustc --edition=2021 --cfg bindings npm.rs -o target/bindings
target/bindings > target/abi.ts
if [ "${1:-}" = --check ]; then
  cmp target/abi.ts ../sdk/typescript/core/src/loop/abi.ts
  cmp target/turn.wasm ../sdk/typescript/core/turn.wasm
else
  cp target/abi.ts ../sdk/typescript/core/src/loop/abi.ts
  install -m 644 target/turn.wasm ../sdk/typescript/core/turn.wasm
fi
