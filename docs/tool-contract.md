# Portable tool contract

This is the target for the breaking release. For the published APIs see
[tools](tools.md) and [confirmation](confirmation.md).

## Dispatch

A read retrieves facts without committing changes. Only reads may paginate.
A proposal returns validated arguments to the host without running a handler.
An action can change business state. Provider adapters describe these tools
and translate messages. They cannot authorize a call.

1. Filter the catalog by all required permissions. Reject missing or empty
   permission lists in a catalog. Recheck access for named calls, including MCP.
2. Validate the provider input, apply schema transformations once per dispatch
   and run any input guard. Stop on failure. Keep a detached JSON snapshot for
   evidence and replay. Use the validated value for preview and execution.
3. Determine whether approval is required. Actions declare required,
   not_required or a function returning one of those values. The host can
   require additional approval. Invalid decisions stop execution.
4. Preview when configured. Required and dynamic approval need a preview.
   Stop if a required preview or trusted approval channel is unavailable.
5. Recheck access and cancellation before invoking the handler. Validate the
   final output before projecting it to the model. An async stream supplies
   only the last yield. An empty stream supplies no result. Discard partial
   yields on interruption or failure, including a timeout.

## Preview and approval

A preview is read-only and contains a nonblank revision, a nonblank summary,
a changes object keyed by field and optional warnings (an array of strings).
Each change has before, after or both, with JSON values. Reject lossy JSON,
nonfinite numbers and oversized previews. The proposed limit is 16 KiB of
compact UTF-8 JSON per preview. Preview data never replaces execution input.

Keep preview metadata out of the tool schema. When a model decision is
requested, send only the relevant summary, changes and warnings. A model
decision to continue cannot satisfy human approval.

Bind approval to principal, tenant, tool name, contract version, normalized
input and the complete preview. On resume, check identity, current permissions
and expiry, validate the saved original input again and compare the normalized
result. Recompute the preview from live data. Compare every field recursively,
ignoring object key order and retaining array order. A changed preview requires
fresh approval. A different principal or tenant cannot use the saved approval.

Rust owns portable matching and transition decisions. The host supplies live
facts and atomically claims the exact approved operation once. Pass the
approved revision as expectedVersion and keep one idempotency key for the
operation. The business API must enforce the version during the update and
deduplicate writes. A conflict requires a fresh preview and approval before
another attempt. The runtime alone cannot guarantee exactly-once delivery.

## Recovery

Cancellation or timeout before handler dispatch means zero invocations.
After dispatch, a lost response or interruption without a definitive outcome
means outcome_unknown. Reconcile with the business system before retrying.
An unresolved operation stays unknown. A confirmed success remains successful
even if output validation, projection or delivery fails. Never replay the
write to repair its presentation.

## Conformance status

Run `npm run conformance` after building. [Stock cases](../test/stock.v1.json)
exercise validation and dispatch across Workers, OpenRouter, AI SDK and MCP.
The SDK tests cover argument mutation, normalization and stream completion.

The [approval cases](../test/fixtures/tool-contract/approval.v1.json) distinguish
handler invocations from successful conditional writes. The current npm replay
checks counts for revision changes (T05), key reordering (T19) and a host
version conflict (T24). It does not yet assert a renewed approval prompt.
The current TypeScript callback checks version and summary. T06–T08 are
skipped until fresh changes and warnings participate in approval matching.
Native Rust recovery currently restores the saved preview. The npm Wasm
driver and native journal have different entry points. The release requires
the same cases, including requiresNewApproval, on both paths and in Python.
