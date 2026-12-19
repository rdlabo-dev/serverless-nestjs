# Swift desktop experiment

Ask how many red bottles remain, record a sale in the app, and ask again.
The [inventory app](../../examples/swift/Inventory.swift) uses offline generation and review callbacks. It needs no model credentials.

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

Look for `12 bottles -> 11 bottles`. The script compiles the app against
the SDK's public module. The app binds the signed-in shop to the lookup
and verifies one read per turn. The other shop's 99 bottles stay out of
generation and review. The [tests](Tests.swift) also cover revocation,
hidden tools, generated proposals matching review inputs and handle lifetime.
The tests, app and replay link the same SDK build. Only tests use `@testable`.

Replace the lookup with your existing `(String) throws -> Int` function.
Bind the signed-in user's shop inside the service. Use `enabled` for changing
permissions and enforce access in the service itself. The scripted reviewer
accepts every lookup for the demo. Real model callbacks receive the question,
generation instructions or review rubric, and visible read evidence.
Each evidence item includes the lookup name, SKU and count. A single turn
can read different SKUs in sequence. Generation returns a lookup or answer.
Only lookups go to review. The runtime checks ordinary replies locally.
Return a verdict permitted by the review rubric
(`accept`, `retry`, `arguments`, `lookup`, `clarify` or `blocked`).
The [shared scenarios](../../test/fixtures/tool-contract/agent-reads.v1.json)
and the correction cases below exercise all six verdicts through `Agent.run`.

During generation, `prompt.required` names the required lookup or reply
(`ask_user` or `explain_blocker`), if any. After an arguments verdict,
compare `prompt.rejectedSku` with the user's request to correct that lookup.
A rejected value is never evidence. Both fields are absent during review.
The [correction cases](../../test/fixtures/tool-contract/argument-correction.v1.json)
check both directions and require exactly one read of the requested SKU.

## How a turn runs

[Contracts.swift](Contracts.swift) defines the model and lookup types.
[Wire.swift](Wire.swift) decodes exactly one runtime step at a time and
encodes receipts. [Agent.swift](Agent.swift) checks access and calls your
callbacks. Only [Turn.swift](Turn.swift) imports the native module from
[`runtime/include`](../../runtime/include). The check compiles the contracts
alone and then with the wire types, both without access to the native module.

## Scope and recovery

Use `Lookup` and `Agent.run` for a synchronous SKU lookup with an integer
count. Each run starts a new turn. Rust drives generation, review and dispatch.

For a general schema, use [TypeScript](../../docs/typescript/reference.md)
with `tool`, Standard Schema and `createAgent`, or [Python](../../docs/python/reference.md)
with an annotated function and `Agent`. Both support threads, streaming
(`runStreamed` and `run_streamed` respectively), proposals and approved actions.
Swift has no high-level equivalent for those features, provider adapters
or MCP. The sale in this app runs directly in the host.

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
