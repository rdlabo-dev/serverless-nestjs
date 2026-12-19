# Kotlin/JVM experiment

Try an existing inventory lookup and verify that a sale changes the count from 12 to 11. The [inventory app](../../examples/kotlin/Inventory.kt) needs no API key. This is a desktop source prototype for Linux and macOS. There is no Maven artifact, Android package or stable ABI.

## Run the example

From the checkout root on Linux or macOS, set `JAVA_HOME` to JDK 21 and
install Rust 1.100.1, a C compiler, `curl`, `unzip` and `shasum`. Run the app
without downloading the linter or running the test suite.

```sh
sh sdk/kotlin/check.sh --example
```

Look for `12 bottles -> 11 bottles`. The app compiles against the public
SDK JAR. It binds the signed-in shop to the lookup and verifies one read
per turn. The other shop's 99 bottles stay out of generation and review.

## Check the SDK

Run `sh sdk/kotlin/check.sh` for the app, tests, dependency checks and lint.
The [script](check.sh) downloads Kotlin 2.5.0, Gson 2.13.2 and, for checks,
ktlint 1.8.0 into a temporary build directory and verifies SHA-256 before
use. Set `KOTLINC` to use a local Kotlin 2.1.21 or 2.5.0 compiler instead.
Supply `GSON_JAR` and `KTLINT_JAR` to reuse matching JARs.

It compiles the [contracts](src/Contracts.kt) alone, then [Wire](src/Wire.kt)
against those contracts and Gson without the native runtime. The full build
uses the [shared JNI bridge](../../runtime/jni/Native.kt) and treats compiler
warnings as errors.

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

Implement [Model](src/Contracts.kt) to propose a `Lookup` or `Answer`. Only lookups go to review. The runtime checks ordinary replies locally. Return one of the verdicts offered by that review's rubric. The Kotlin
`Verdict` values are `Accept`, `Retry`, `Arguments`, `Lookup`, `Clarify` and
`Blocked`. The shared Rust runtime owns the default step budget and decides
which requests follow a verdict. Each visible `Evidence` pairs its original
`Lookup` with the count. The [shared scenarios](../../test/fixtures/tool-contract/agent-reads.v1.json)
and the correction cases below exercise all six verdicts, multiple SKUs and revoked access through `Agent.run`. The binding rechecks access before execution and disclosure. Bind identity and resource authorization in the app's lookup. An unavailable read raises `SecurityException`.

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
