#!/bin/sh
set -eu
prepared=${2:-}
if [ -n "$prepared" ]; then prepared=$(cd "$prepared" && pwd); fi
cd "$(dirname "$0")/../../runtime"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
trap 'exit 1' INT TERM HUP
: "${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
export PATH="$JAVA_HOME/bin:$PATH"
java -XshowSettings:properties -version 2>&1 | grep -Eq 'java.specification.version = 21$' || {
  echo 'Expected JDK 21' >&2; exit 1
}
rustc --version | grep -q '^rustc 1\.100\.1 ' || { echo 'Expected Rust 1.100.1' >&2; exit 1; }
# CI and local runs use the same pinned downloads. A supplied JAR must match.
dependency() {
  file=$1
  if [ ! -f "$file" ]; then
    case "$file" in
      "$out"/*) curl -fsSL --retry 3 "$2" -o "$file" ;;
      *) echo "Missing dependency $file" >&2; exit 1 ;;
    esac
  fi
  echo "$3  $file" | shasum -a 256 -c -
}
maven=https://repo.maven.apache.org/maven2
compiler=${KOTLINC:-}
if [ -z "$compiler" ]; then
  dependency "$out/compiler.zip" \
    https://github.com/JetBrains/kotlin/releases/download/v2.5.0/kotlin-compiler-2.5.0.zip \
    eed3e0c994d7588d27f74e80c5623a97118006d78ed2c5bb756af97903815a27
  unzip -q "$out/compiler.zip" -d "$out"
  compiler=$out/kotlinc/bin/kotlinc
fi
version=$(bash "$compiler" -version 2>&1)
echo "$version"
case "$version" in
  *"kotlinc-jvm 2.1.21 "*|*"kotlinc-jvm 2.5.0 "*) ;;
  *) echo 'Expected Kotlin 2.1.21 or 2.5.0' >&2; exit 1 ;;
esac
GSON_JAR=${GSON_JAR:-$out/gson.jar}
dependency "$GSON_JAR" "$maven/com/google/code/gson/gson/2.13.2/gson-2.13.2.jar" \
  dd0ce1b55a3ed2080cb70f9c655850cda86c206862310009dcb5e5c95265a5e0
compile() {
  bash "$compiler" -Werror -jvm-target 21 "$@"
}
if [ "${1:-}" != --example ]; then
  KTLINT_JAR=${KTLINT_JAR:-$out/ktlint.jar}
  dependency "$KTLINT_JAR" "$maven/com/pinterest/ktlint/ktlint-cli/1.8.0/ktlint-cli-1.8.0-all.jar" \
    369ad2b789f95a011f807e1fcb690ccef80bd7cd014fd139e73ae82dcc0baeab
  java -jar "$KTLINT_JAR" jni/Native.kt ../sdk/kotlin/src/*.kt ../sdk/kotlin/tests/*.kt ../examples/kotlin/*.kt
  # Contracts compile alone. Wire requires only the contracts and Gson.
  compile ../sdk/kotlin/src/Contracts.kt -d "$out/contracts.jar"
  compile ../sdk/kotlin/src/Wire.kt -cp "$out/contracts.jar:$GSON_JAR" -d "$out/wire.jar"
fi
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
classpath="$out/sdk.jar:$GSON_JAR"
run() {
  "$JAVA_HOME/bin/java" -Dfile.encoding=UTF-8 -Djava.library.path="$native" -cp "$classpath:$1.jar" "$2"
}
run "$out/inventory" inventory.InventoryKt
if [ "${1:-}" = --example ]; then exit 0; fi
compile ../sdk/kotlin/tests/*.kt -cp "$out/sdk.jar:$GSON_JAR" -Xfriend-paths="$out/sdk.jar" -d "$out/check.jar"
run "$out/check" dev.agentinside.ChecksKt
if [ "${1:-}" = --replay ]; then
  if [ -n "$prepared" ]; then cd "$prepared"; fi
  node ../test/native/check.mjs Kotlin "$JAVA_HOME/bin/java" -Dfile.encoding=UTF-8 \
    -Djava.library.path="$native" -cp "$classpath:$out/check.jar" dev.agentinside.ReplayKt
fi
