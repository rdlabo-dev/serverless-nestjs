# Pause and resume an action

Use this when an authenticated person must see the exact proposed change
before a write. The runtime stops after review and validation, settles the
run, and persists the command. By default, approval executes that command without
another model call. [Execution checkpoints](execution.md) opt into a reviewed answer after the write. See the [type-checked example](invocation.mts).

## Define the action

```ts
const reserve = tool({
  kind: ToolKind.Action,
  description: 'Reserve bottles',
  inputSchema: z.strictObject({ sku: z.string(), quantity: z.number().int().positive() }),
  async approve({ sku, quantity }, { context }: ToolContext<Services>) {
    const stock = await context.inventory.find(sku);
    if (!stock || quantity > stock.available) return false;
    return {
      summary: 'Reserve ' + quantity + ' bottles of ' + sku + '?',
      version: stock.version,
    };
  },
  async execute(args, { context, idempotencyKey, expectedVersion }: ToolContext<Services>) {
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

`approve` runs once at proposal time and again before a confirmed write.
Use a side-effect-free check for this flow. Return a nonempty, user-safe
summary identifying the exact change and a stable version of the business
record. A changed summary or version invalidates the request. Only the
business API can atomically check permissions, stock and the expected
version alongside the write. It must enforce the supplied idempotency key.

Boolean approvals retain their existing meaning. `true` allows immediate
execution. `false` performs no write and reports `confirmation_required`
in the tool trace. The runtime returns a fixed notice without another model call or a resumable command. Never use `true` to
bypass a pending decision. Standalone and MCP calls report confirmation
required for an object decision and cannot consume agent approvals.

## Register once, decide per request

```ts
const agent = createAgent({
  provider,
  tools: { reserve },
  storage: { conversations },
  execution: { interrupts: true, version: 'inventory-v1', ttlMs: 300_000 },
});

const thread = agent.startThread({ scope: [tenantId, userId] });
const turn = await thread.run('Reserve six bottles of red', { context });
if (turn.finishReason === 'interrupted') {
  const { interruptId, summary, expiresAt } = turn.interrupt;
  const approved = await showConfirmation(summary, expiresAt);
  const result = await thread.resume({ interruptId, approved }, { context });
  console.log(result.finishReason, result.text);
}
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
parsed result against the saved arguments. By default a resume returns a text RunResult
with zero model usage. The status reply is deterministic. No private result
or original command appears in the browser response or observer events.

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
| Completed | Duplicate approval returns the receipt while it remains current. A subsequent turn replaces the receipt. |

After worker loss or a failed receipt save, a claimed thread rejects new
work. Reconcile the interrupt ID against the business API under the same
store lock before marking the record completed or invalidated. A lock and
a receipt cannot guarantee exactly-once effects in an unrelated database.

The server observer receives `interrupt.created` after the pending record
is saved and `interrupt.resolved` after its first durable decision. Approved
means the claim was stored, not that the write succeeded. Other outcomes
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
