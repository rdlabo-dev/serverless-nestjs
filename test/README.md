# Agent Inside conformance tests

Run `npm run conformance` from the repository root after `npm ci`.
The suite uses the distributed JavaScript entry points, local tools, an in-process
MCP transport and offline model responses. It makes no paid inference requests.

## Stock contract v1

[stock.v1.json](stock.v1.json) is a language-neutral fixture. Define the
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
  through an authenticated agent, thread, standalone binding and MCP.
- [Thread snapshot v1](../packages/core/test/snapshot.v1.json) is the
  persistence fixture. [Durability tests](../packages/core/test/durable.test.mjs)
  cover rejection, expiry, reconciliation and abandoned streams.
- [Execution tests](../packages/core/test/execution.test.mjs) cover recovery,
  steering, cancellation, non-disclosure, rejection events and metering.
- `npm run verify` additionally checks library internals, including encrypted
  records, missing transcript targets, bounded compaction and error accounting.
