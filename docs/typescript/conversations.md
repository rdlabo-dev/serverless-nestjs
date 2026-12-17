# Conversations

“For six?” makes sense after [the first availability check](README.md#ask-about-a-table).
Keep those turns together even if they arrive in separate HTTP requests.

### Continue a thread

Use a handle in a CLI, or keep just the ID in a server session. Both routes
use the same execution queue and history. A standalone `agent.run(message)`
creates a new thread and returns its ID.

```js
const thread = agent.startThread();
const first = await thread.run('A table for four tonight?');
if (first.finishReason === 'completed') {
  const resumed = agent.resumeThread(first.threadId);
  await resumed.run('For six?');
  await agent.run('And for five?', { threadId: first.threadId });
}
```

When configuring `storage.conversations`, supply an authenticated principal or a trusted scope.
On a shared server pass `{ scope: [tenantId, userId] }` to both handle
factories or directly to `agent.run`. Keep handles private. Bind the current
`context`, `allowedTools`, `budget` and `signal` on each run. An unknown
ID or mismatched scope returns `thread_not_found` before inference.
[HTTP example](http.md#share-one-agent)

### Persist a conversation

By default the agent keeps the 100 most recently saved chats in memory.
To change the capacity, import `memoryThreadStore` from the root package
and set `storage: { conversations: memoryThreadStore(500) }`. This limits
chat count, not bytes or billing accounts. A restart clears local history.
An evicted ID returns `thread_not_found` before inference.

For persistence set
`storage.conversations` to a `ThreadStore` with `load(key)` and
`save(key, snapshot)`. Treat the key as opaque and persist the opaque string,
including checkpoints. Runs sharing a store object and key serialize in
one isolate. Across workers, implement `ThreadStore.withLock` on every
instance sharing the same backing store. For example, a store backed by
a service with a keyed exclusive lock can delegate to it.

```ts
const conversations: ThreadStore = {
  load: (key) => db.load(key),
  save: (key, snapshot) => db.save(key, snapshot),
  withLock: (key, work) => locks.exclusive(key, work),
};
```

Verify a custom `ThreadStore` or `BudgetStore` with the conformance helpers from `@agent-inside/core/testing`:

```ts
import { testThreadStore, testBudgetStore } from '@agent-inside/core/testing';

await testThreadStore(() => createMyThreadStore(), { requireLock: true });
await testBudgetStore(() => createMyBudgetStore());
```

Use an isolated test store. These checks write synthetic records and exercise
one store instance. Test coordination across workers separately. See
[Store recipes](store-recipes.md) for a runnable SQLite example and PostgreSQL,
Cloudflare D1 and Redis persistence options.

The optional lock covers loading, inference, tool calls and saving. Use the
entire opaque key. Hold exclusivity until the callback settles, return its
result and release even on failure. Renew leases through long turns.
Never let a database retry the callback after a conflict. It may already
have written to another service. Without a shared lock, distinct workers
can overwrite each other's updates. Enforce retention in the store.

Try a restart locally. Save this as `resume.mjs` in the package directory
and run `node resume.mjs` after the [offline setup](../../README.md#try-it-offline).
It creates a private temporary directory and removes it after the demo.

```js
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { fileThreads } from './examples/typescript/file-threads.mjs';
import { tools } from './examples/typescript/support/inventory.mjs';
import { localProvider as provider } from './examples/typescript/support/local-provider.mjs';

const dir = await mkdtemp(join(tmpdir(), 'stock-'));
async function connect() {
  return createAgent({ model: aiSdk(provider), tools, storage: { conversations: await fileThreads(dir) } });
}
try {
  const first = await (await connect()).run('red', { scope: ['local'] });
  const restarted = await connect();
  const next = await restarted.run('blue', { scope: ['local'], threadId: first.threadId });
  console.log(next.finishReason, next.threadId === first.threadId);
} finally {
  await rm(dir, { recursive: true, force: true });
}
```

Expect `completed true`. The [Node file store](../../examples/typescript/file-threads.mjs)
uses atomic file replacement with one writer and a versioned snapshot string.
It stores plaintext. For production, control retention, protect stored data
and coordinate writers across processes. Persist [usage](usage.md) separately.

### Actions and existing tools

[Migrate SDK handlers](tool-migration.md) to the Core builder. Use a
[durable conversation](confirmation.md) for human approval. An approval
applies only to the displayed version of the operation.

Suppose the restaurant also lets staff reserve bottles. Start with your
existing `model`, a `stock` read and the inventory service for the signed-in
user. Import `createAgent`, `tool` and `ToolKind` from `@agent-inside/core`
and `z` from `zod`. Add `reserve` beside `stock`. The key supplies the tool name.
`ToolKind.Read`, `ToolKind.Proposal` and `ToolKind.Action` are the same
values as `'read'`, `'proposal'` and `'action'`. Use `ToolKind.Proposal`
without an execution handler to prepare a draft. Chat returns
`Proposal prepared. No action taken.`
For writes, verify an authenticated confirmation against the exact arguments.
The host owns authorization, receipt expiry and idempotency.

```js
const reserve = tool({
  kind: ToolKind.Action,
  description: 'Reserve bottles',
  inputSchema: z.strictObject({ sku: z.string(), quantity: z.number().int().positive() }),
  outputSchema: z.object({ quantity: z.int().nonnegative() }),
  approval: 'required',
  async preview({ sku, quantity }) {
    const stock = await inventory.find(user, sku);
    if (!stock || quantity > stock.available) throw new Error('Insufficient stock');
    return {
      revision: stock.version,
      summary: `Reserve ${quantity} bottles of ${sku}?`,
      changes: { available: { before: stock.available, after: stock.available - quantity } },
    };
  },
  execute: (args, { idempotencyKey, expectedVersion }) =>
    inventory.reserveOnce(user, args, { idempotencyKey, expectedVersion }),
  toModelOutput: result => ({ quantity: result.quantity }),
  reply: result => `Reserved. ${result.quantity} bottles remain.`,
});
const agent = createAgent({ model, tools: { stock, reserve } });
```

An Action ends the turn. After `execute` succeeds, the runtime returns
`Action completed.` or the string from `reply(result)`. Select only public
data for this text. No model call follows the Action.

The example above returns `Confirmation required. No action taken.`
until you [enable interrupts with a locking store](confirmation.md).
On approval the runtime checks the preview again before executing the write.
Use [structured terminal tools](structured.md) for typed application replies.

Define application tools with `tool` from `@agent-inside/core`. The adapter
rejects local SDK handlers and provider tools that require SDK approval.

Return a separate value for each concurrent read. If an async handler reuses a mutable
buffer, copy its contents before resolving. Another handler can overwrite the
buffer before the runtime receives the result. For parallel model reads, Core
rejects reuse of the same top-level result object when either read is asynchronous.
This check cannot detect shared nested buffers. Copy those too, for example
with `return structuredClone(buffer)` before resolving.

Return plain JSON from reads. Dates become UTC ISO strings in model feedback
and saved history. Project objects with custom `toJSON` methods into public
fields yourself. A public read wrapper on the AI SDK adapter can return `undefined` from `retain`
to omit the call and its result from future history. This still exposes the
result to the current model and keeps any separate host references.

### Conversation results

`run` resolves to a `RunResult`. Both the agent and thread also expose
`runStreamed` for progress events. The final event and the result promise
share the same turn. These events describe execution, not token deltas.

```js
const { events, result } = thread.runStreamed('Check again');
for await (const event of events) console.log(event.type);
const turn = await result;
if (turn.finishReason === 'completed') console.log(turn.text);
else console.error(turn.errorCode, turn.text);
```

`text` is the answer or an English error message. Only a completed turn advances history.
Check `finishReason` before displaying the answer.
Invalid configuration can throw. Inspect `usage.totalTokens`, `usage.cost`
and `usage.calls` for this run, `budget` for the account balance and
`trace` for model choices, reviews and tool calls. Use `toResponse()`
for client JSON. See [structured replies](screen.md#structured-replies-in-the-restaurant-app)
for typed terminal tools and screen streaming.
