# Portable tool contract

“Which tables are free?” reads data. “Fill in four” prepares a form.
“Change my booking” can lead to a write. Declare that difference once
so each adapter knows how to handle the request.

For implementation examples, see [TypeScript tools](typescript/tools.md)
and [Python functions](python/tools.md).

## Dispatch

A read retrieves facts without committing changes. Only reads may paginate.
A proposal returns validated arguments to the host without running a handler.
An action can change business state. Provider adapters describe these tools
and translate messages. They cannot authorize a call.

1. Offer only enabled tools within the verified credential scope. Apply the same check to direct calls and recheck the target before dispatch.
2. Validate the provider input and apply schema transformations once per dispatch. Stop on failure. Keep a detached JSON snapshot for
   evidence and replay. Use the validated value for preview and execution.
3. Determine whether approval is required. TypeScript actions with a preview
   and no explicit policy require approval. Explicit policies are required,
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
nonfinite numbers and oversized previews. The limit is 16 KiB of
compact UTF-8 JSON per preview. Preview data never replaces execution input.

Keep approval evidence and the internal revision out of model inputs and
external tool results. Chat derives a read from an action with a preview
when TypeScript omits `approval` or Python omits `preview_enabled`. It
inherits action access. Use `approval: 'required'` or `preview_enabled=False`
for confirmation only. A named TypeScript `previewOf` takes precedence.
MCP requires explicit registration. The read returns only summary, changes and
warnings. The host must authorize disclosure of every nested field.
A forecast never consumes approval or calls the action handler. The
application must keep its preview callback free of side effects.
When requesting a model decision, send only the relevant display fields. A model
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

In TypeScript, after a standalone or MCP dispatch throws, a configured
`reconcile` can check the original business key in the same request.
A disconnect can prevent this check. For a later request, store the key
and outcome durably and authorize any status lookup. Python versioned
actions use the [host journal](python/confirmation.md).
The two bindings do not exchange pending records.

## Conformance status

Run `npm run conformance` after building. [Stock cases](../test/fixtures/stock.v1.json)
exercise validation and dispatch across Workers, OpenRouter, AI SDK and MCP.
The SDK tests cover argument mutation, normalization and stream completion.

The [approval cases](../test/fixtures/tool-contract/approval.v1.json) distinguish
handler invocations from successful conditional writes. Replay them in the
TypeScript agent, native Rust journal and Python binding. Check that changed
revisions, fees, targets and warnings require another decision (T05–T08),
object key order alone leaves approval valid (T19) and a conditional write
conflict prompts for a new approval without committing a change (T24).

## Declaration and inference cost

Run `node eval/tool-contract.mjs` after a build. It uses scripted model
responses and the same inventory operations for all three policies. The
optional `--tokens` flag uses a locally installed `js-tiktoken` package.
The following counts use version 1.0.21 with the o200k_base encoding.
They describe the JSON tool array, including adapter declarations. They
are not provider billing data.

| Registered operations | SDK bytes | SDK tokens | Workers bytes | Workers tokens |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 2,651 | 642 | 4,030 | 926 |
| 50 | 13,331 | 3,202 | 14,670 | 3,446 |
| 100 | 26,681 | 6,402 | 27,970 | 6,596 |

The initial array was byte-for-byte identical for immediate actions,
immediate actions with a preview and actions requiring approval. Each
scripted read used five model calls including classification and review.
An action used three. No permission-restricted tool was visible to an
unauthorized principal. The optional host review callback is disabled
in this comparison.

The [provider tests](../sdk/typescript/core/test/media-providers.test.mjs) inject
responses into real SDK serializers. The [Lambda test](../sdk/typescript/core/test/lambda-approval.test.mjs)
uses local processes with a shared locking store to verify cold starts,
identity isolation and concurrent resume. Neither test needs live credentials.
