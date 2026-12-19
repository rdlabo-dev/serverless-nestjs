#!/bin/sh
set -eu
prepared=${2:-}
if [ -n "$prepared" ]; then prepared=$(cd "$prepared" && pwd); fi
cd "$(dirname "$0")/../../runtime"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
trap 'exit 1' INT TERM HUP
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
: "${KTLINT_JAR:?Set KTLINT_JAR to the pinned standalone ktlint JAR}"
export PATH="$JAVA_HOME/bin:$PATH"
java -XshowSettings:properties -version 2>&1 | grep -Eq 'java.specification.version = 21$' || {
  echo 'Expected JDK 21' >&2; exit 1
}
rustc --version | grep -q '^rustc 1\.100\.1 ' || { echo 'Expected Rust 1.100.1' >&2; exit 1; }
compiler=${KOTLINC:-$(command -v kotlinc || true)}
: "${compiler:?Install kotlinc or set KOTLINC}"
version=$(bash "$compiler" -version 2>&1)
echo "$version"
case "$version" in
  *"kotlinc-jvm 2.1.21 "*|*"kotlinc-jvm 2.5.0 "*) ;;
  *) echo 'Expected Kotlin 2.1.21 or 2.5.0' >&2; exit 1 ;;
esac
echo "369ad2b789f95a011f807e1fcb690ccef80bd7cd014fd139e73ae82dcc0baeab  $KTLINT_JAR" | shasum -a 256 -c -
java -jar "$KTLINT_JAR" jni/Native.kt ../sdk/kotlin/src/*.kt ../sdk/kotlin/tests/*.kt ../examples/kotlin/*.kt
if [ -z "${GSON_JAR:-}" ]; then
  for jar in "$HOME"/.gradle/caches/modules-2/files-2.1/com.google.code.gson/gson/2.13.2/*/gson-2.13.2.jar; do GSON_JAR=$jar; done
  test -f "$GSON_JAR" || { echo "Set GSON_JAR to gson-2.13.2.jar" >&2; exit 1; }
fi
echo "dd0ce1b55a3ed2080cb70f9c655850cda86c206862310009dcb5e5c95265a5e0  $GSON_JAR" | shasum -a 256 -c -
compile() {
  bash "$compiler" -Werror -jvm-target 21 "$@"
}
# The public contracts have no JSON or native dependency. Wire must work without JNI.
compile ../sdk/kotlin/src/Contracts.kt -d "$out/contracts.jar"
compile ../sdk/kotlin/src/Wire.kt -cp "$out/contracts.jar:$GSON_JAR" -d "$out/wire.jar"
case "$(uname -s)" in
  Darwin) platform=darwin; ext=dylib; rpath=@loader_path ;;
  Linux) platform=linux; ext=so; rpath='$ORIGIN' ;;
  *) exit 1 ;;
esac
cargo build --locked --release --no-default-features --target-dir "$out" --lib
native=$out/release
cc -shared -fPIC -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/$platform" \
  -Iinclude jni/turn.c -L"$native" -lturn_probe -Wl,-rpath,"$rpath" -o "$native/libinside_kotlin.$ext"
compile jni/Native.kt ../sdk/kotlin/src/*.kt -cp "$GSON_JAR" -include-runtime -d "$out/sdk.jar"
compile ../examples/kotlin/Inventory.kt -cp "$out/sdk.jar" -d "$out/inventory.jar"
compile ../sdk/kotlin/tests/*.kt -cp "$out/sdk.jar:$GSON_JAR" -Xfriend-paths="$out/sdk.jar" -d "$out/check.jar"
classpath="$out/sdk.jar:$GSON_JAR"
run() {
  "$JAVA_HOME/bin/java" -Dfile.encoding=UTF-8 -Djava.library.path="$native" -cp "$classpath:$1.jar" "$2"
}
run "$out/inventory" inventory.InventoryKt
run "$out/check" dev.agentinside.ChecksKt
if [ "${1:-}" = --replay ]; then
  if [ -n "$prepared" ]; then cd "$prepared"; fi
  node ../test/native/check.mjs Kotlin "$JAVA_HOME/bin/java" -Dfile.encoding=UTF-8 \
    -Djava.library.path="$native" -cp "$classpath:$out/check.jar" dev.agentinside.ReplayKt
fi
