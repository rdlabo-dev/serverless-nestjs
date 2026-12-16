#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# Use a separate output directory so Python and the native loader cannot
# accidentally pick up each other's libturn_probe builds.
out="$PWD/target/native/release"
# build.sh covers the shared turn suite. This feature set also exposes the native ABI.
cargo test --locked --no-default-features --lib native::
cargo build --locked --release --no-default-features --target-dir target/native --lib --example native
node native/check.mjs Rust "$out/examples/native"

case "$(uname -s)" in
  Darwin) platform=darwin; ext=dylib ;;
  Linux) platform=linux; ext=so ;;
  *) echo "Swift and JNI probes support Darwin and Linux only" >&2; exit 1 ;;
esac
if command -v swiftc >/dev/null; then
  swiftc -I native -L "$out" -lturn_probe -Xlinker -rpath -Xlinker "$out" native/main.swift -o "$out/swift-replay"
  node native/check.mjs Swift "$out/swift-replay"
else
  echo 'Swift skipped (swiftc unavailable)'
fi

compiler=${KOTLINC:-$(command -v kotlinc || true)}
if [ -n "$compiler" ] && command -v javac >/dev/null; then
  if [ -z "${JAVA_HOME:-}" ]; then
    case "$platform" in
      darwin) JAVA_HOME=$(/usr/libexec/java_home) ;;
      linux) JAVA_HOME=$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")") ;;
    esac
  fi
  cc -shared -fPIC -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/$platform" native/jni.c \
    -L"$out" -lturn_probe -Wl,-rpath,"$out" -o "$out/libturn_jni.$ext"
  bash "$compiler" native/Replay.kt -include-runtime -d "$out/replay.jar"
  node native/check.mjs Kotlin java -Dfile.encoding=UTF-8 -Djava.library.path="$out" -cp "$out/replay.jar" Replay
else
  echo 'Kotlin skipped (kotlinc or JDK unavailable)'
fi
