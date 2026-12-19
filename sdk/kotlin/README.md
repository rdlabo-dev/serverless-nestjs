# Kotlin/JVM experiment

Try an existing inventory lookup and verify that reserving one bottle changes the count from 12 to 11. The [offline check](tests/Checks.kt) needs no API key. This is a desktop source prototype for Linux and macOS. There is no Maven artifact, Android package or stable ABI.

## Run the example

From the checkout root, use JDK 21 with `JAVA_HOME` set, `kotlinc` on PATH (or set `KOTLINC` to its shell launcher), Rust 1.100.1 with Cargo, a C compiler, and `shasum`. The script uses Gson 2.13.2 from the local Gradle cache or `GSON_JAR`. If needed, fetch it into a temporary directory. The script verifies the pinned SHA-256 before compilation.

```sh
(
  set -eu
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  export GSON_JAR="$tmp/gson.jar"
  curl -fsSL https://repo.maven.apache.org/maven2/com/google/code/gson/gson/2.13.2/gson-2.13.2.jar -o "$GSON_JAR"
  sh sdk/kotlin/check.sh
)
```

Look for `Kotlin inventory 12 -> 11`. The script builds the Rust library, JNI bridge and Kotlin examples together, runs the checks and removes its build directory. To also compare the native receipt stream with Wasm, first build the [turn evaluation](../../eval/turn/build.sh) after `npm ci`, then run `sh sdk/kotlin/check.sh --replay`. An optional second argument points to the `runtime` directory in a prepared checkout of the same revision.

## Use your existing lookup

```kotlin
import dev.agentinside.*

fun stock(sku: String): Int = if (sku == "red") 12 else 0

fun ask(model: Model, canRead: () -> Boolean): String {
    val lookup = Read("stock", enabled = canRead, execute = ::stock)
    return Agent(model, listOf(lookup)).run("How many red bottles?")
}
```

Implement [Model](src/Agent.kt) to propose a `Lookup` or `Answer` and review it using the supplied instructions. A review verdict can trigger another attempt. The binding rechecks access before execution and disclosure. Bind identity and resource authorization in the app's lookup. An unavailable read raises `SecurityException`.

## Coverage

- The Kotlin `Agent` handles synchronous reads with one string argument named `sku` and a public integer count. The Rust engine validates proposals, sequences reviews and controls dispatch.
- Unlike the TypeScript and Python SDKs, this prototype has no bundled provider, streaming, general schema binding, persistent thread API or MCP adapter. Writes are tested only through raw receipts.
- `Turn.open(steps, catalogJSON).use { turn -> turn.step(receiptJSON) }` starts one native turn. Each call returns the next JSON request. Keep one owner, drive steps in order, and always close the handle. Closing twice is safe. Steps after close fail.
- The test simulates explicit approval, a changed preview and recovery from a lost response. Real apps must bind the journal to the caller and operation, atomically claim the exact approved record after rechecking authorization and expiry, condition writes on the expected version and deduplicate by operation ID. Reconcile uncertain claims before retrying. Never hand the raw receipt channel to a model.
