# Kotlin/JVM experiment

Try an existing inventory lookup and verify that a sale changes the count from 12 to 11. The [inventory app](../../examples/kotlin/Inventory.kt) needs no API key. This is a desktop source prototype for Linux and macOS. There is no Maven artifact, Android package or stable ABI.

## Run the example

Run from the checkout root on desktop Linux or macOS. This experiment
supports Kotlin/JVM 2.5.0 and 2.1.21 only, targeting JDK 21 with Rust
1.100.1. Set `JAVA_HOME` to the JDK root. Install Cargo, a C compiler,
`curl`, `unzip` and `shasum`. If you already have a supported compiler
on PATH, skip the compiler download, extraction and `KOTLINC` assignment.

```sh
(
  set -eu
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' HUP INT TERM
  curl -fsSL https://github.com/JetBrains/kotlin/releases/download/v2.5.0/kotlin-compiler-2.5.0.zip -o "$tmp/compiler.zip"
  echo "eed3e0c994d7588d27f74e80c5623a97118006d78ed2c5bb756af97903815a27  $tmp/compiler.zip" | shasum -a 256 -c -
  unzip -q "$tmp/compiler.zip" -d "$tmp"
  export KOTLINC="$tmp/kotlinc/bin/kotlinc"
  export GSON_JAR="$tmp/gson.jar" KTLINT_JAR="$tmp/ktlint.jar"
  curl -fsSL https://repo.maven.apache.org/maven2/com/google/code/gson/gson/2.13.2/gson-2.13.2.jar -o "$GSON_JAR"
  curl -fsSL https://repo.maven.apache.org/maven2/com/pinterest/ktlint/ktlint-cli/1.8.0/ktlint-cli-1.8.0-all.jar -o "$KTLINT_JAR"
  sh sdk/kotlin/check.sh
)
```

The check verifies the SHA-256 digests of Gson 2.13.2 and ktlint 1.8.0.
It compiles the [contracts](src/Contracts.kt) alone, then [Wire](src/Wire.kt)
against those contracts and Gson without the native runtime. The full build
uses the [shared JNI bridge](../../runtime/jni/Native.kt). The script lints
the bridge, binding and examples and treats Kotlin compiler warnings as errors. With the same environment, run
`java -jar "$KTLINT_JAR" --format runtime/jni/Native.kt sdk/kotlin/src/*.kt sdk/kotlin/tests/*.kt examples/kotlin/*.kt`
to apply formatting after verifying the JAR.

Look for `12 bottles -> 11 bottles`. The app compiles against the public
SDK JAR. It binds the signed-in shop to the lookup and verifies one read
per turn. The other shop's 99 bottles stay out of generation and review.

The [tests](tests/Checks.kt) also exercise approval and recovery. The script builds the Rust library, JNI bridge and Kotlin examples together, runs the checks and removes its build directory. To also compare the native receipt stream with Wasm, first build the [turn evaluation](../../eval/turn/build.sh) after `npm ci`, then run `sh sdk/kotlin/check.sh --replay`. An optional second argument points to the `runtime` directory in a prepared checkout of the same revision.

## Use your existing lookup

```kotlin
import dev.agentinside.*

fun stock(sku: String): Int = if (sku == "red") 12 else 0

fun ask(model: Model, canRead: () -> Boolean): String {
    val lookup = Read("stock", enabled = canRead, execute = ::stock)
    return Agent(model, listOf(lookup)).run("How many red bottles?")
}
```

Implement [Model](src/Contracts.kt) to propose a `Lookup` or `Answer` and review it using the supplied instructions. Return one of the verdicts offered by that review's rubric. The Kotlin
`Verdict` values are `Accept`, `Retry`, `Arguments`, `Lookup`, `Clarify` and
`Blocked`. The shared Rust runtime owns the default step budget and decides
which requests follow a verdict. Each visible `Evidence` pairs its original
`Lookup` with the count. The [shared scenarios](../../test/fixtures/tool-contract/agent-reads.v1.json)
exercise all six verdicts, multiple SKUs and revoked access through `Agent.run`. The binding rechecks access before execution and disclosure. Bind identity and resource authorization in the app's lookup. An unavailable read raises `SecurityException`.

During generation, `prompt.required` names the required lookup or reply
(`ask_user` or `explain_blocker`), if any. After an arguments verdict,
compare `prompt.rejectedSku` with the user's request to correct that lookup.
A rejected value is never evidence. Both fields are absent during review.
The [correction cases](../../test/fixtures/tool-contract/argument-correction.v1.json)
check both directions and require exactly one read of the requested SKU.

For a general schema, use [TypeScript](../../docs/typescript/reference.md)
with `tool`, Standard Schema and `createAgent`, or [Python](../../docs/python/reference.md)
with an annotated function and `Agent`. Both support threads, streaming
(`runStreamed` and `run_streamed` respectively), proposals and approved actions.
Kotlin has no high-level equivalent for those features, provider adapters
or MCP. The sale in this app runs directly in the host.

## Coverage

- The Kotlin `Agent` handles synchronous reads with one string argument named `sku` and a public integer count. The Rust engine validates proposals, sequences reviews and controls dispatch.
- `Turn.open(steps, catalogJSON).use { turn -> turn.step(receiptJSON) }` starts one native turn. Each call returns the next JSON request. Keep one owner, drive steps in order, and always close the handle. Closing twice is safe. Steps after close fail.
- The test simulates explicit approval, a changed preview and recovery from a lost response. Real apps must bind the journal to the caller and operation, atomically claim the exact approved record after rechecking authorization and expiry, condition writes on the expected version and deduplicate by operation ID. Reconcile uncertain claims before retrying. Never hand the raw receipt channel to a model.
