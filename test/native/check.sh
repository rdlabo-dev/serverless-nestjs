#!/bin/sh
set -eu
cd "$(dirname "$0")/../../runtime"
# Use a separate output directory so Python and the native loader cannot
# accidentally pick up each other's libturn_probe builds.
out="$PWD/target/native/release"
# build.sh covers the shared turn suite. This feature set also exposes the native ABI.
cargo test --locked --no-default-features --lib native::
cargo build --locked --release --no-default-features --target-dir target/native --lib --example native
node ../test/native/check.mjs Rust "$out/examples/native"

case "$(uname -s)" in
  Darwin) platform=darwin; ext=dylib; rpath=@loader_path ;;
  Linux) platform=linux; ext=so; rpath='$ORIGIN' ;;
  *) echo "Swift and JNI probes support Darwin and Linux only" >&2; exit 1 ;;
esac
# Link against a staging copy and move it away before launching either
# host. An absolute dependency on the staging directory must fail.
stage="$PWD/target/native/stage"
bundle="$PWD/target/native/relocated"
mkdir -p "$stage" "$bundle"
lib="libturn_probe.$ext"
cp "$out/$lib" "$stage/$lib"
if [ "$platform" = darwin ]; then
  install_name_tool -id "@rpath/$lib" "$stage/$lib"
  codesign --force --sign - "$stage/$lib"
fi

if command -v swiftc >/dev/null; then
  swiftc -I include -L "$stage" -lturn_probe -Xlinker -rpath -Xlinker "$rpath" ../test/native/main.swift -o "$stage/swift-replay"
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
  cc -shared -fPIC -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/$platform" -Iinclude jni/turn.c \
    -L"$stage" -lturn_probe -Wl,-rpath,"$rpath" -o "$stage/libinside_kotlin.$ext"
  bash "$compiler" jni/Native.kt ../test/native/Replay.kt -include-runtime -d "$stage/replay.jar"
else
  echo 'Kotlin skipped (kotlinc or JDK unavailable)'
fi

mv "$stage/$lib" "$bundle/"
if command -v swiftc >/dev/null; then
  mv "$stage/swift-replay" "$bundle/"
  node ../test/native/check.mjs Swift "$bundle/swift-replay"
fi
if [ -n "$compiler" ] && command -v javac >/dev/null; then
  mv "$stage/libinside_kotlin.$ext" "$stage/replay.jar" "$bundle/"
  node ../test/native/check.mjs Kotlin java -Dfile.encoding=UTF-8 -Djava.library.path="$bundle" -cp "$bundle/replay.jar" Replay
fi
