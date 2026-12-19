# Swift desktop experiment

Ask how many red bottles remain, record a sale in the app, and ask again.
The example uses a synchronous model callback. It needs no model credentials.

```sh
sh sdk/swift/check.sh
```

Run from the repository root. This experiment supports **macOS arm64 only**,
with Swift 6.4.x in Swift 6 language mode and Rust 1.100.1. Install the
matching Swift toolchain, Cargo and native linker. The script checks the
platform and compiler versions, runs `swift format lint --strict` and compiles
with `-swift-version 6 -warnings-as-errors`. It removes its temporary build
directory on exit. There is no SwiftPM release, bundled binary, iOS support
or stable ABI.

Expect `Swift verified 12 → 11 bottles, revoked access and handle lifetime`.
The [test](Tests.swift) also checks that a revocation during review prevents
the lookup and that a hidden tool cannot be called by name.

```swift
var count = 12
let stock = Lookup("stock") { sku in sku == "red" ? count : 0 }
let agent = Agent(model: { _, request in
    switch request {
    case .generate(_, let results, _):
        if let value = results.last { return .answer("\(value) bottles") }
        return .lookup("stock", sku: "red")
    case .review:
        return .accept
    }
}, tools: [stock])
print(try agent.run("How many red bottles?"))
count -= 1
print(try agent.run("How many red bottles?"))
```

Replace the lookup with your existing `(String) throws -> Int` function.
Bind the signed-in user's shop inside the service. Use `enabled` for changing
permissions and enforce access in the service itself. The scripted reviewer
accepts every proposal for the demo. Real model callbacks receive the question,
generation instructions or review rubric, and visible read evidence.

## Scope and recovery

The Swift `Agent` supports one SKU per proposal and integer results. Rust
drives generation, review and dispatch. Each run starts a new turn. Unlike
the TypeScript and Python SDKs, this experiment has no provider adapters,
streaming, general schemas, thread storage or high-level action API.

For lower-level integrations, call `Turn.open(steps:catalogJSON:)`, use
`defer { turn.close() }`, and pass each UTF-8 JSON receipt to `turn.step(_:)`.
The wrapper copies the reply before releasing the lock. Close is idempotent.
Use one owner to keep receipts in order.

After the shared [runtime checks](../../test/README.md) have built the
TypeScript and Wasm reference, run `sh sdk/swift/check.sh --replay`.
An optional second argument selects a prepared checkout's absolute
`runtime/` directory at the same revision. The [native suite](../../test/native/check.mjs)
compares every request, including approval and recovery in separate processes.
The host must authenticate the person, persist the exact pending record,
atomically claim it after human approval and retain the original key.
Resume a claimed write by reconciliation. Never repeat the write to obtain
a missing receipt. The replay simulates persisted records and makes no
external writes.
