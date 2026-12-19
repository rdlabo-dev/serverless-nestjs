# Agent Inside conformance tests

When a staff member checks stock, chat and MCP should agree on the count
and enforce the same permissions. Run these checks when changing an adapter.

Run `npm run conformance` from the repository root after `npm ci`.
The suite uses the distributed JavaScript entry points, local tools, an in-process
MCP transport and offline model responses. It makes no paid inference requests.

## Stock contract v1

[stock.v1.json](fixtures/stock.v1.json) is a language-neutral fixture. Define the
named read with a closed object input. Require every property, apply each
listed constraint, then run each case in a fresh invocation. Compare the
schema exposed to the caller and the exact sequence of business calls.
A rejected input cannot reach the handler. An accepted input must reach
it once with the original values. A successful read returns `{"stock":12}`.
Provider-specific wrapper fields and generated prose are outside this contract.

The TypeScript runner captures Workers AI request bodies, OpenRouter chat
requests, Vercel AI SDK model calls and MCP list/call responses. Add an adapter
without changing the fixture. Incompatible contracts get a new version.

## Other boundaries

- [Permission and approval tests](shared.test.mjs) exercise the same action
  through a scoped agent, thread, standalone binding and MCP.
- [Thread snapshot v1](../sdk/typescript/core/test/snapshot.v1.json) is the
  persistence fixture. [Durability tests](../sdk/typescript/core/test/durable.test.mjs)
  cover rejection, expiry, reconciliation and abandoned streams.
- [Execution tests](../sdk/typescript/core/test/execution.test.mjs) cover recovery,
  steering, cancellation, non-disclosure, rejection events and metering.
- `npm run verify` additionally checks library internals, including encrypted
  records, missing transcript targets, bounded compaction and error accounting.

### Recovery and compression contracts

| Condition | Required outcome | Offline coverage |
| --- | --- | --- |
| A write succeeds before save fails | Reconcile by key, avoid another write | [Durable](../sdk/typescript/core/test/durable.test.mjs) |
| Caller cancels or abandons progress during a save failure | Keep the debit and allow only authorized read discard | [Execution](../sdk/typescript/core/test/execution.test.mjs) |
| A reviewer identifies a correction | Preserve source text and private candidate IDs across two restarts | [Durable](../sdk/typescript/core/test/durable.test.mjs) |
| Pressure from a large read | Reduce earlier evidence before dropping dialogue | [Live history](../sdk/typescript/core/src/context/live-evidence.spec.ts) |
| A shorter summary costs more tokens | Keep the previous boundary and account for the attempt | [Managed](../sdk/typescript/core/src/providers/ai-sdk/managed.spec.ts) |
| An encrypted conversation expires or cannot authenticate | Omit or reject the complete record | [Runtime](../sdk/typescript/core/test/runtime.test.mjs) |
| Ambiguous receipt or missing exchange | Reject the snapshot before dispatch | [Wire cases](../sdk/typescript/core/test/snapshot-cases.v1.json) |

Use the [schema](fixtures/thread-snapshot.v1.schema.json) and wire cases together.
Schema validation alone cannot enforce the relationships between receipt
IDs and stored operations. Run `npm run verify` for the full table.

### Review an inventory lookup through the host SDK

[The read scenarios](fixtures/tool-contract/agent-reads.v1.json) exercise
the high-level agent, separately from native receipt replay. In each script,
`generate` supplies a stock lookup for strings starting with `@` and an
answer otherwise. Check that each review sees the last proposed lookup.
Ordinary replies finish without a review. In `clarify`, reject the guessed red
SKU and ask which SKU the user meant without reading stock. Red has 12 bottles
and white has 4. Check the exact sequence of reads, the visible SKU/count
pairs at each model call and the final text. Rejected proposals never count
as evidence. In `revoked`, remove access during review and require a stop
with no lookup. Scripted replies do not measure live model quality.

[Argument correction](fixtures/tool-contract/argument-correction.v1.json)
runs the lookup in both directions. The offline model starts with the wrong
SKU. It can correct the call only when the next generation receives the
rejected SKU and can compare it with the user's request. Only the requested
SKU may run, once. Answer from the resulting evidence. The rejected input
is temporary correction context and must not become evidence.
