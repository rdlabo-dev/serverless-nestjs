# Pause and resume an action

Use this when an authenticated person must see the exact proposed change
before a write. The runtime stops after review and validation, settles the
run, and persists the command. Approval executes it and returns the
[Action reply](conversations.md#actions-and-existing-tools) without another
model call. See the [type-checked example](invocation.mts).

For example, a staff member sees “Reserve 6 bottles” with stock going from
12 to 6. If another sale changes that stock, show the updated preview and
ask again before committing. The inventory service must still check the
current version and permissions in the transaction that reserves the bottles.

Use a [form proposal](screen.md) if the user only wants to fill in the
quantity and will submit it through your existing checkout.

## Choose who reviews a preview

Set `execution.requireApproval: true` with interrupts to require human
approval even for immediate actions. An action without a valid preview
cannot run under that policy. Supply `execution.reviewPreview` to ask a
host-selected model whether to continue. For example, a host can ask a
review model to check the fee against the customer's stated limit.

```ts
async function reviewPreview(display: Omit<ToolPreview, 'revision'>) {
  return (await reviewModel.check(display)) === 'continue' ? 'continue' as const : 'stop' as const;
}
```

The callback receives the summary, changes and optional warnings. The host
owns its model connection, costs and timeouts. Returning `'continue'` leaves
all human approval requirements in place. A changed target goes through
review again before a new interrupt can be issued. A matching resume
requires no extra inference. Keep sensitive data out of the display fields.

## Define the action

```ts
const reserve = tool({
  kind: ToolKind.Action,
  description: 'Reserve bottles',
  inputSchema: z.strictObject({ sku: z.string(), quantity: z.number().int().positive() }),
  approval: 'required',
  async preview({ sku, quantity }, { context }: ToolContext<Services>) {
    const stock = await context.inventory.find(sku);
    if (!stock || quantity > stock.available) throw new Error('Insufficient stock');
    return {
      summary: 'Reserve ' + quantity + ' bottles of ' + sku + '?',
      revision: stock.version,
      changes: { available: { before: stock.available, after: stock.available - quantity } },
    };
  },
  async execute(args, { context, idempotencyKey, expectedVersion }: ActionContext<Services>) {
    if (!idempotencyKey || !expectedVersion) throw new Error('Missing confirmation');
    const result = await context.inventory.reserveOnce(args, { idempotencyKey, expectedVersion });
    if (!result.ok) throw new Error('Reservation failed');
    return result;
  },
});
```

A resolved `execute` marks the operation complete. Adapt your service's result
at this boundary. For example, the service above reports failures with
`{ ok: false }`. A thrown error after a claim can leave the outcome unknown.
[Reconcile it](#reconcile-an-uncertain-write) before trying the operation again.

Set `approval` to `'required'`, `'not_required'` or a function returning one
of these values for the validated input and request context. Provide a
side-effect-free `preview` for required and dynamic policies. Only a constant
`'not_required'` may omit it. A failed or invalid preview stops execution.

Return plain JSON of at most 16 KiB with a nonempty `revision` and `summary`,
a `changes` object and optionally a `warnings` array of strings. Each change
has a `before` value, an `after` value or both. Include all material details
in the user-facing summary, including any fees and warnings.

The runtime recomputes the preview before a confirmed write. A change to
any field, including a warning or fee at the same revision, requires a new
decision. Object key order is ignored. A renewed interrupt has a new ID and
the original expiry. Show its updated summary and collect a fresh decision.
The business API must check permissions, stock and `expectedVersion` atomically
with the write and enforce the supplied idempotency key. Return
`{ status: 'version_conflict' }` only if the conditional write had no effect
and a new preview is needed.

A required action without a resumable confirmation flow stops with
`confirmation_required`. Standalone and MCP calls cannot consume agent
approvals. Use `'not_required'` only when immediate execution is safe or
another trusted layer enforces confirmation.

## Register once, decide per request

```ts
const agent = createAgent({
  model,
  tools: { reserve },
  storage: { conversations },
  execution: { interrupts: true, version: 'inventory-v1', ttlMs: 300_000 },
});

const thread = agent.startThread({ scope: [tenantId, userId] });
let turn = await thread.run('Reserve six bottles of red', { context });
while (turn.finishReason === 'interrupted') {
  const { interruptId, summary, changes, warnings, expiresAt } = turn.interrupt;
  const approved = await showConfirmation({ summary, changes, warnings, expiresAt });
  turn = await thread.resume({ interruptId, approved }, { context });
}
console.log(turn.finishReason, turn.text);
```

Pass `{ context }` on both calls when a tool needs request services.
With permissioned tools and `auth`, use `{ principal }` in place of scope.
The policy resolves current services and grants on both requests. On HTTP
servers save the thread ID on interruption, then bind the same authenticated
thread with `agent.resumeThread(threadId, { principal })`. Forward only
`{ interruptId, approved }` from the explicit decision UI. The runtime
rejects extra fields. Never treat a free-text reply as approval. Manual
scopes must be derived from the trusted session and include membership and
access versions. Supply the same server-derived tool restrictions on resume.

The default TTL is five minutes. Change `execution.version` when the
tool implementation or schema changes incompatibly. Arguments must round-trip
through JSON. The runtime revalidates the original input and checks the
parsed result against the saved arguments. A successful `resume` returns
a text RunResult with zero model usage. The first approval uses `reply(result)`
if configured. Repeated approvals return `Action completed.`

## Storage and failure recovery

Use a persistent `ThreadStore` with `withLock`. Store the complete
snapshot string, including the private interrupt record, under its opaque key.
Protect this record like the original data. Hold a cross-worker exclusive
lock through load, claim, business execution, and receipt save. Each save
must be durable when its promise resolves. A transaction that can roll back
the claim after a write or automatically replay its callback is unsuitable.

| State | Behavior |
| --- | --- |
| Pending | The run has settled and released its lock. A new message conflicts until decision or expiry. |
| Expired, invalidated or declined | The original command can no longer execute. A new request needs a fresh review. |
| Claimed | The durable claim precedes the write. Never retry an uncertain result. |
| Completed | Duplicate approval returns `Action completed.` while the receipt remains current. A subsequent turn replaces the receipt. |

When the next question arrives on the same authorized thread, Workers and
AI SDK pass the last completed or declined approval status to generation
and review. This signal contains no approval ID, arguments or result.
A request to stop cannot undo a completed operation. Show the recorded
outcome and request fresh approval for any reversal.

After worker loss or a failed receipt save, a claimed thread rejects new
work. Reconcile the interrupt ID against the business API under the same
store lock before marking the record completed or invalidated.

The server observer receives `interrupt.created` after the pending record
is saved and `interrupt.resolved` after its first durable decision. Approved
marks a stored claim. Other outcomes
are declined, expired or invalidated. Expiry is observed on access. Events
are best-effort telemetry without approval IDs and never replace receipts.

### Cancel a pending operation

Disconnecting, closing a stream or aborting an HTTP request does not revoke a
saved approval request. To cancel it, submit `approved: false` for its exact
interrupt ID. The first durable decision wins across devices. Cancellation
cannot undo a dispatched write. Only the original principal under the same
authorization scope can decide. Do not impersonate a requester to delegate
approval. MCP and `bindTools()` independently enforce grants and confirmation
and have no access to the saved decision.

### Reconcile an uncertain write

An Action can supply `reconcile: async ({ idempotencyKey, context, abortSignal }) =>
context.inventory.lookupOutcome(idempotencyKey, abortSignal)`. Query the
authoritative business ledger using the same key you forwarded in `execute`.
Return `completed`, `not_executed` (definitively no effect, including in-flight
work), or `unknown`. Absence from an eventually consistent index is unknown.

For a claimed operation, submit the original approval again or use
`thread.recover(runId)` with checkpoints. Under the thread lock, the runtime
rechecks authorization and the execution version. If the claim has an
execution checkpoint, the budget account must also match the saved account.
With interrupts alone, the claim stores no budget account.

Even after expiry, reconciliation only queries the operation status.
It never invokes the model or retries the write.
Confirmed outcomes replace the claim with a deterministic receipt. A fresh
request is required after non-execution. Unknown outcomes, exceptions and
missing handlers leave the claim blocked. The lookup itself must be safe to repeat.
