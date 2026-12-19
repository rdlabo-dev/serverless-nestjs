#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' INT TERM HUP
cargo build --locked --manifest-path runtime/Cargo.toml --release --no-default-features --lib --target-dir "$work/target"
lib="$work/target/release"
compile() {
  swiftc -I test/native -L "$lib" -lturn_probe -Xlinker -rpath -Xlinker "$lib" sdk/swift/Turn.swift "$@"
}
compile sdk/swift/Agent.swift sdk/swift/Tests.swift -o "$work/tests"
"$work/tests"
if [ "${1:-}" = --replay ]; then
  compile sdk/swift/Replay.swift -o "$work/replay"
  cd "${2:-$root/runtime}"
  node ../test/native/check.mjs SwiftSDK "$work/replay"
fi
