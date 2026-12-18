# Recover a task at a tool boundary

The connection drops after the service accepts a reservation. Before trying
again, check whether the write took effect. A checkpoint records where to
resume. Your service must still recognize a repeated write.

Use a normal `agent.run()` for short requests. For multi-step work, enable
checkpoints on a trusted thread with a persistent, locking conversation store.

```ts
import { authorizedTools, createAgent } from '@agent-inside/core';

const agent = createAgent({ model, tools: authorizedTools(auth, tools) })
  .threads({ conversations }, { version: 'inventory-v1', checkpoints: true });
const thread = agent.startThread({ principal });
const execution = thread.runStreamed('Analyze red wine inventory');
for await (const event of execution.events) {
  if (event.type === 'run.started') await remember(thread.id, event.runId);
}
const turn = await execution.result;
```

Keep the IDs on the server. To restore the last saved checkpoint in another
worker, bind the same principal and use the original run ID.

```ts
const thread = agent.resumeThread(threadId, { principal });
const turn = await thread.recover(runId);
```

Every server-side run includes `turn.threadId` and `turn.runId`, including
failed and cancelled runs. An explicit one-off run has a null thread ID. Keep the starting event if the process may exit
before returning a turn. A recovery keeps the original execution ID on the
turn. Events and trace entries identify each new inference segment separately.
The public HTTP response excludes the execution ID.

Cancellation stops work but preserves saved evidence. After cancellation or
disconnect, pass the same trusted context to `await thread.discard(turn.runId, { context })` to abandon a read-only
checkpoint. A named budget can move between agent and run configuration
when the account ID, period type and backing store stay the same. The host
must keep the store consistent. Supply the original budget account. With authentication, the agent resolves the context. It returns true only when the matching checkpoint was removed.
It preserves conversation history and settled charges. A stale ID, different
owner, approval or write receipt prevents removal. Store failures reject.

Recovery from a read starts a new, separately metered inference segment. Pass the same
budget account, fresh balances and appropriate limits on each segment.
The stored token count covers usage through the last saved tool boundary.
Use shared budget storage for settlement. A worker crash can leave a hold
until its TTL expires.

- Only portable reads and actions support checkpoints. Use text turns.
- Each successful read records JSON arguments and results. Keep these
  records private. Recovery uses the last saved result per read and validated
  argument set. Nested object key order is ignored. Array order matters.
  A snapshot reflects the prior run and may be out of date. Recheck current state in the business API before writing.
- An immediate write records a claim before dispatch. Enforce the provided
  idempotency key in your API. Recovery of a completed write returns
  `Action completed.` without inference. An uncertain claim blocks recovery and new messages until
  the host reconciles it under the lock.
  With `approvedAction`, return a unique, non-secret business key from the approval
  callback. The journal stores it for reconciliation. Resolve outstanding claims
  from older versions manually if the journal key differs from the business key.
- The first checkpoint is written at a tool boundary. Recovery cannot restart
  arbitrary JavaScript, replay a model stream or recover before that point.
  An expired or incompatible checkpoint cannot be resumed. Change the version
  when changing tools or their visibility, and rotate access versions as usual.
- Use the [confirmation storage contract](confirmation.md#storage-and-failure-recovery).
  Manual scopes must include identity and current membership versions.
  External MCP clients own their execution loop and cannot resume a chat.

## Continue after confirmation

Threads expose `resume` when interrupts are enabled and `recover` and `discard` when checkpoints are enabled. TypeScript infers the methods from the configuration.

To use both, pass `{ version: "inventory-v1", checkpoints: true, interrupts: true }` as the second argument to `threads`.
Pass the original budget account on resume. Approval rechecks the command,
executes it once and returns the [Action reply](confirmation.md). Approval,
decline and receipt replay use no model calls.

After steering, a checkpoint can contain `execution.replayFrom`, the first
index in `facts` eligible for replay (default zero). Older preview readers
reject this field. Upgrade all readers before steering checkpointed runs.
Finish affected runs before rolling back.

## Keep a long turn within the model window

Before dropping earlier pending dialogue, the runtime can compact large
read results in the active turn, oldest first. The projection marks omitted
data and keeps small scalar fields when they fit. It never slices a list
into an apparently complete result. A provider overflow can use the same
projection for a bounded retry. Calls, arguments, action receipts and the
original checkpoint remain intact. Review sees the reduced prompt too.

## Correct a running task

```ts
const execution = thread.runStreamed('Analyze wine sales');
const accepted = execution.steer('Only French wines');
const turn = await execution.result;
```

The handle belongs to one in-process invocation. A correction becomes user
input at the next inference boundary. It invalidates a stale proposed write
or answer and its review. Earlier reads remain evidence. After a correction
the model can repeat a read with the same arguments. Recovery only reuses
results obtained since the latest applied correction. All attempts consume the same
limits. A successful `steer` queues the instruction. Once a write
or final reply is being dispatched, steering returns false. A later request
can use a new turn. Use `execution.cancel()` for cooperative cancellation.
A cancellation cannot roll back an operation already dispatched. Authenticate
the owner before forwarding any live controls. Never share a handle between users.

## Parallel reads

Set `limits: { maxParallelReads: 3 }` to allow up to three independent
read calls in a single model step. The default is one. Only opt in when
the services in your context support concurrent access. The model chooses
whether to batch. Validation and review cover every proposed read before
dispatch. A duplicate, denied or mixed batch cannot start a write or even
a partial read. I/O may finish out of order. The next model input and the
checkpoint retain proposal order. A failing read does not cancel siblings
already in flight. The turn waits for them to settle.

With one read per step, the OpenAI Chat and Responses SDK adapters request
one call at a time for local tools. The runtime still checks every proposal.
A read may supply just one piece of evidence. Its reviewer receives the
descriptions of supplied top-level arguments whose JSON values survive
validation unchanged. Describe units, offsets and exclusions on those fields.

## JSON storage

Store the exact string passed to `save(key, snapshot)` and return it unchanged
from `load(key)`. Return `undefined` only for a missing key. Core validates
the version and cross-record links before execution. Authenticate and
encrypt stored data separately. Keep lock and save atomic across workers.

Version 1 uses camelCase JSON, finite numbers, safe integer counters and
Unix milliseconds for deadlines. Treat generated UUIDs as opaque,
case-sensitive strings. The summary boundary is a zero-based decimal
assistant message index. Preserve ordering and each entire tool exchange.
Use
[the portable fixture](../../sdk/typescript/core/test/snapshot.v1.json) for other runtimes.
Reject unknown versions. Migrate a copy under lock using an explicit reader
for its original version before replacing the record. Never reset a claim.

Checkpoints bind the available tool names and access version to the stored
snapshot. Only the original owner can discard a matching unfinished read after
access changes. Discard never restores prior messages or retries an operation.
Older readers reject the optional `access` field. Upgrade readers together and
start fresh conversations when moving to the new storage keys.

The [versioned schema](../../test/fixtures/thread-snapshot.v1.schema.json) describes
the wire shape. The [acceptance cases](../../sdk/typescript/core/test/snapshot-cases.v1.json)
also exercise invariants across fields. A reader must reject incomplete
exchanges, duplicate observation offsets, mismatched history suffixes and
inconsistent write receipts. A pending command stores its original input
and validated arguments as JSON object strings. Preserve those strings
exactly. An absent optional field means no record of that kind. Do not
substitute null. Treat the complete snapshot as private, including any
verbatim user statements in the checkpoint. On deletion, remove derived
memory as well as source rows.

When using interrupts without checkpoints, keep the dispatch budget scope
or token account on the approval and its claim until reconciliation.
Older readers reject records with the new token field or a scoped claim.
Upgrade readers before writing these claims. Earlier writers omitted token accounts and
claim scopes, so drain outstanding writes under their original configuration
before upgrading. If the original scope is uncertain, check the business
receipt directly. Never retry the write to reconstruct a receipt.

## Rolling upgrades

Keep the original runtime and tool contract with each unfinished operation.
Record their versions alongside the private snapshot under the same lock.
Route a resume, claim lookup or cancellation to that worker, even during
rollback. If it is unavailable, leave the record intact and reconcile with
the business service. Never turn a routing failure into an empty thread.

New pending approvals carry `previewVersion: 1`. Older strict readers reject
this field. Deploy the readers before sending new operations to the new
writer. This reader accepts earlier full previews. It stops before charging
a dispatch when a legacy record contains only a revision. A revision is
opaque, so its contents alone cannot identify the writer. Keep the original
route until all pending approvals and claims on that route have drained.

## Durable attachments

To resume a run that includes attachments, enable checkpoints and provide
`storage.artifacts` alongside your locked conversation store. Its two methods are
`put(key, parts, expiresAt)` and `get(key)`. Store the ordered parts with their
`Uint8Array` bytes, enforce the absolute expiry in Unix milliseconds, and
automatically delete expired entries, including abandoned uploads. Use private
storage and treat the entire key as opaque and sensitive.

A run stores its input separately before inference. The checkpoint holds an ID,
SHA-256 digest and deadline. On recovery or approval the agent reauthorizes the
caller, loads the input under the same authorized thread key and checks the
digest and model capabilities. Missing or changed content stops the operation.
Declining a request and reconciling a claimed write do not need the original bytes.
After completion, a new question sees conversation text only.
