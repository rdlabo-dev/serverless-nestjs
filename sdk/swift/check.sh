#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
if [ "$(uname -s)/$(uname -m)" != Darwin/arm64 ] ||
  ! swiftc --version | grep -Eq 'Swift version 6[.]4([.]| )' ||
  ! rustc --version | grep -q '^rustc 1[.]100[.]1 '; then
  echo 'Requires macOS arm64, Swift 6.4.x and Rust 1.100.1' >&2
  exit 1
fi
swift format lint --strict sdk/swift/*.swift
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' INT TERM HUP
cargo build --locked --manifest-path runtime/Cargo.toml --release --no-default-features --lib --target-dir "$work/target"
lib="$work/target/release"
compile() {
  swiftc -swift-version 6 -warnings-as-errors -I test/native -L "$lib" -lturn_probe -Xlinker -rpath -Xlinker "$lib" sdk/swift/Turn.swift "$@"
}
compile sdk/swift/Wire.swift sdk/swift/Agent.swift sdk/swift/Tests.swift -o "$work/tests"
"$work/tests"
if [ "${1:-}" = --replay ]; then
  compile sdk/swift/Replay.swift -o "$work/replay"
  cd "${2:-$root/runtime}"
  node ../test/native/check.mjs SwiftSDK "$work/replay"
fi
