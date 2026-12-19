#!/bin/sh
set -eu
prepared=${2:-}
if [ -n "$prepared" ]; then prepared=$(cd "$prepared" && pwd); fi
cd "$(dirname "$0")/../../runtime"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
trap 'exit 1' INT TERM HUP
: "${JAVA_HOME:?Set JAVA_HOME to a JDK}"
compiler=${KOTLINC:-$(command -v kotlinc || true)}
: "${compiler:?Install kotlinc or set KOTLINC}"
if [ -z "${GSON_JAR:-}" ]; then
  for jar in "$HOME"/.gradle/caches/modules-2/files-2.1/com.google.code.gson/gson/2.13.2/*/gson-2.13.2.jar; do GSON_JAR=$jar; done
  test -f "$GSON_JAR" || { echo "Set GSON_JAR to gson-2.13.2.jar" >&2; exit 1; }
fi
echo "dd0ce1b55a3ed2080cb70f9c655850cda86c206862310009dcb5e5c95265a5e0  $GSON_JAR" | shasum -a 256 -c -
case "$(uname -s)" in
  Darwin) platform=darwin; ext=dylib; rpath=@loader_path ;;
  Linux) platform=linux; ext=so; rpath='$ORIGIN' ;;
  *) exit 1 ;;
esac
cargo build --locked --release --no-default-features --target-dir "$out" --lib
native=$out/release
cc -shared -fPIC -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/$platform" \
  -DJava_Replay_open=Java_dev_agentinside_Native_open \
  -DJava_Replay_step=Java_dev_agentinside_Native_step \
  -DJava_Replay_close=Java_dev_agentinside_Native_close \
  ../test/native/jni.c -L"$native" -lturn_probe -Wl,-rpath,"$rpath" -o "$native/libinside_kotlin.$ext"
bash "$compiler" ../sdk/kotlin/src/*.kt ../sdk/kotlin/tests/*.kt -cp "$GSON_JAR" -include-runtime -d "$out/check.jar"
run() {
  "$JAVA_HOME/bin/java" -Dfile.encoding=UTF-8 -Djava.library.path="$native" -cp "$out/check.jar:$GSON_JAR" "$@"
}
run dev.agentinside.ChecksKt
if [ "${1:-}" = --replay ]; then
  if [ -n "$prepared" ]; then cd "$prepared"; fi
  node ../test/native/check.mjs Kotlin "$JAVA_HOME/bin/java" -Dfile.encoding=UTF-8 \
    -Djava.library.path="$native" -cp "$out/check.jar:$GSON_JAR" dev.agentinside.ReplayKt
fi
