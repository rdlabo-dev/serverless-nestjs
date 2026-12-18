# Where a turn decision belongs

The intended owner of every portable runtime rule is Rust. A language binding
adapts types and performs I/O. The application owns business facts and permission
to act. If adding another language would require copying a decision, put that
decision in Rust once.

The [shared Rust engine](src/engine.rs) runs in the [native turn](src/lib.rs)
and the [npm command driver](src/driver.rs). The native API accepts structured
receipts. The [TypeScript host](../sdk/typescript/core/src/loop/turn.ts) executes
commands using JS callbacks and supplies facts about native values. Node
compiles the embedded module once. Workers import a precompiled module.
Native Rust,
Swift and Kotlin replays verify the same decisions. The table describes
ownership across the runtime and its hosts.

| Area | Rust decides | Binding, package or application supplies |
| --- | --- | --- |
| Turn | Next step, retries, tool visibility, duplicate suppression, stopping and recovery | Input, cancellation signals, actual execution results |
| Model | Shared instructions, review criteria, tiers, fallback and retry limits | Provider capabilities, model IDs, request encoding, network calls and streaming |
| Tools | Portable schema constraints, eligible batches, dispatch order and disclosure rules | Native type hints, Standard Schema transforms, validated inputs, actual functions and app-specific projections |
| Approval | What requires approval, what it must match and how a receipt affects the turn | Authenticated identity, user decision, atomic consumption, idempotent commit and reconciliation |
| Context | Selection, compression policy, ordering and snapshot invariants | History pages, token measurements, summary calls, storage and locking |
| Usage | Charge arithmetic, limits and settlement rules | Usage reports, rates, account identity and atomic reservations and settlement |
| Auth | Scope intersection and delegation rules | Login, OAuth protocol, credential verification, revocation and current membership |
| MCP | Shared tool contract, allowed operations and result mapping | Protocol SDK, session and transport. Direct calls stay usable without a model or a chat loop |
| Events | Ordering, public failure categories and retry safety | Native exceptions, cancellation, delivery, OpenTelemetry export and framework integration |

## What the bindings share

- [Billing](src/billing.rs) prices a receipt and compares exact decimal
  amounts. [Limits](src/limits.rs) checks token totals, partial grants and
  exhaustion. Bindings select the account and period, supply outstanding
  holds, and atomically persist changes. An expired hold frees capacity
  without invalidating a later receipt.
- [Signals](src/signals.rs) resolves conflicting status codes and provider
  codes and converts fractional retry delays to milliseconds. The client
  reads HTTP headers, performs the wait and observes cancellation.
- [Evidence selection](src/engine.rs) visits results newest first. A page
  restart supersedes earlier pages only for the same query. Hosts measure
  wire bytes and keep complete call/result pairs in the journal.

- [Read batches](src/engine.rs) default to one call. Rust exports the
  [default](src/limits.rs) to TypeScript through the generated policy and
  checks batch size and read eligibility in both turn drivers. A start
  receipt can narrow a configured limit. Hosts advertise parallel support
  to providers and execute approved calls. Delegation can require a
  stricter serial limit. The comparison harness explicitly enables pairs.
- [Generation budgets](src/engine.rs) count retries and prevent work once
  exhausted. Entry points still choose different starting budgets.
  [TypeScript](../sdk/typescript/core/src/loop/generation.ts) defaults to
  four managed steps or two structured steps plus a final generation.
  [Python](../sdk/python/agent_inside/__init__.py) defaults to five and
  permits zero for journal recovery. Workers require a positive step count.
  Compare equal explicit budgets when testing equivalent turns.
- Workers and Python construct the turn before reserving budget or
  classifying input. Rust validates limits. Adapters reject values that
  JSON would silently coerce. Native replay can supply limits on its
  first receipt.
- Rust selects visible dispatch indices and replacements separately for
  generation and review. A missing index hides a superseded page. A null
  replacement keeps the original host value. The hosts measure serialized
  bytes, preserve native argument order and format the selected entries for
  their providers. Python keeps proposal and verdict pairs together.

## Remaining migration work for the next release

| Remaining code | Reason to keep it and condition for removal |
| --- | --- |
| Published turn bindings | The JS host still owns the provider conversation, structured reply tools, native values, asynchronous dispatch and history. Both public paths pass interned signatures to the same Rust driver after native argument validation. Keep the binding tests for transformed inputs, resumed reads, cancellation and shared buffers. |
| Published routing, history, account storage, approval and event handling | The probes cover a subset. Require compatible provider streaming, persistent history, atomic settlement, permission rechecks, write recovery and event order on each supported target before replacing the corresponding policy. |
| Workers call normalization and Python signature handling | Workers retains provider IDs, native validation and transformations. Python expands function defaults and checks native types. Share any further policy once equivalent typed receipts can preserve these details. Keep native adapters for types and I/O. |
| Private host catalog and receipt handling | Workers direct execution accepts actions only with a versioned journal. Python supports both legacy and versioned journals. Native probes replay fixed proposals. Keep permission checks and atomic claims with the host. |
| Published auth and MCP | The npm and native bindings use the same Rust grant policy for scope intersection and delegation. The npm catalog asks Rust for visibility at discovery and dispatch. The host verifies credentials, refreshes membership and parent grants, checks app-defined resource containment and handles HTTP challenges. |

Keep the TypeScript runtime available until supported package formats load the
replacement without a new installation requirement. Run the [conformance
suite](../test/README.md) and [journeys](../eval/README.md) for each
consumer. Check answer quality, duplicate and unsupported claims, cost per
success and latency under comparable live conditions. Scripted replay can
establish dispatch parity only. Remove each superseded policy after its last
consumer has migrated and the rollback path has been tested.

## Follow a write

1. The app exposes only operations the caller can use. Rust can narrow this set.
2. The binding validates the proposed input and reports the values the tool
   would receive. Rust decides whether to request review, correction or dispatch.
3. A dispatch request confers no authority. The host checks current permissions
   and consumes approval for the exact operation before committing. A stale
   approval or changed membership must prevent execution.
4. A confirmed write ends generation. The host supplies the user-facing receipt.
   An unknown result requires reconciliation before another attempt. A failed
   save must never turn a completed write into a fresh one.

## Move one rule

Reproduce a user-visible difference. Keep a single decision in Rust for both
bindings. Compare the offered tools, calls, evidence, cost and result against
the existing paths. For model-facing changes compare live quality separately.
Remove the old implementation when the replacement covers its consumers,
including recovery and deployment. Keep verification tools outside the default
install. The internal JSON exchange is free to change.

## Model SDK boundary

Every shared agent capability must be usable without installing `ai`.
Only provider-specific capabilities may require that provider's SDK.
The published TypeScript runtime remains the rollback path during migration.
Keep the reference build until the last consumer has moved and both upgrade
and rollback have been exercised with pending and claimed operations.

| Input | Owner and execution policy |
| --- | --- |
| Portable tool | Bind once to a host function. Present a schema to the model and keep the executable in the host. |
| SDK application tool | Reject registration. Define the operation with Core and let the host enforce approval. |
| Provider-defined tool | Reject approval requirements the host cannot enforce. Record remote execution separately from local operations. |
| Model response | The connection translates messages, media, streaming and usage. The runtime owns retry decisions. Disable automatic SDK retries where the runtime retries. |

Keep raw provider messages at the connection boundary. Review sees authorized,
size-bounded evidence before further generation compression. App references,
credentials and private result fields stay out of both requests.
A changed input shape requires a distinct validated execution value. A resumed
operation must never run an input transformation a second time.
