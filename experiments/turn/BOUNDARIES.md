# Where a turn decision belongs

The intended owner of every portable runtime rule is Rust. A language binding
adapts types and performs I/O. The application owns business facts and permission
to act. If adding another language would require copying a decision, put that
decision in Rust once.

Today the [published TypeScript runtime](../../packages/core/src/README.md)
still runs independently. Only the [offline experiment](README.md) calls
[Rust](src/lib.rs) through Wasm and PyO3. The table describes ownership as
code moves, not a list of shipped features.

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
including recovery and deployment. Keep the experiment out of the default
install until then. The internal JSON exchange is free to change.
