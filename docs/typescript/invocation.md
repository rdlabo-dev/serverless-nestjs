# Run options

A lookup from a booking screen may need a shorter deadline than a background
report. Set limits for the current request. Apply [user limits](usage.md#per-user-allowances) in your app.
See the [type-checked example](invocation.mts) for the full setup.

## Set ceilings once, narrow them for a request

```ts
const agent = createAgent({ model, tools });
const defaults = { instructions: 'Report exact counts.', onEvent: observe };

const turn = await agent.run(message, {
  ...defaults,
  limits: { maxSteps: 3, maxOutputTokens: 800 },
  budget: { accountId, limitTokens, usedTokens },
  signal: request.signal,
});
```

`limits` applies to one invocation. Each field uses the tighter configured
value. `budget` owns a cumulative account, reservations and settlement.
`signal` allows external cancellation. Never copy untrusted JSON into
these options. Derive the account and ceilings on the server.

| Limit | What it counts |
| --- | --- |
| `maxToolOutputBytes` | Byte ceiling for a tool response before paging. |
| `maxSteps` | Generation attempts including drafts, corrections and transport retries. |
| `maxTokens` | Admission across classification, generation, review and compaction. Zero disables model work. The last in-flight response may cross the threshold and is billed in full. |
| `maxOutputTokens` | Per-generation provider cap, including summary generation. Custom direct transports must declare and implement support. |
| `maxRetries` | Recovery attempts across retryable generation failures, default one. Zero disables transport recovery. Review corrections still count against steps. |
| `timeoutMs` | Cooperative deadline starting before queueing. The first deadline or caller cancellation wins. |

All providers default to five generation attempts. Set `maxSteps: 0` to
skip model calls. The maximum is 4,294,967,295. A workflow that reads two sources and
then writes an answer needs at least three generation attempts if each
read is proposed separately. A correction can consume another attempt.
Parallel reads can execute concurrently after individual reviews. Those
reviews run sequentially and also consume tokens.

Output caps and timeouts are positive safe integers. Timeouts must
fit a signed 32-bit timer. See [parallel reads](execution.md) for the positive integer `maxParallelReads`. `maxToolOutputBytes` requires at least 128 bytes. Use `limits.maxSteps` and `limits.maxTokens` per request. Misplaced limits are rejected before inference. A limit never
increases a smaller reservation. Cancellation cannot roll back a write.
The runtime waits for outstanding work and settlement, even when a handler
ignores the signal. Pass the signal to downstream operations. Unrelated
model requests inside application tools are outside the runtime meter.

## Get a typed result

```ts
const output = z.object({
  wines: z.array(z.object({ name: z.string(), remaining: z.number() })),
});

const turn = await agent.run('Which wines are low?', { output });
if (turn.finishReason === 'completed') {
  for (const wine of turn.output.wines) console.log(wine.name, wine.remaining);
}
```

The same schema works with `thread.run` and both `runStreamed` methods.
Checkpointed runs accept text only. Approval alone supports typed output.
Use a trusted Standard Schema validator with a Standard JSON Schema input
converter for Draft 2020-12. Zod 4.5.4 and later in the 4.x line provide both. With Valibot, pass
`output: toStandardJsonSchema(schema)` from `@valibot/to-json-schema`.
A missing converter fails before any model call.

Tool inputs use the same contract. Supply an object schema and keep the
transformed arguments object-shaped. Both chat and MCP advertise the fields
before transformation. The handler receives validated values. For example,
`inputSchema: toStandardJsonSchema(v.strictObject({ sku: v.string() }))`
rejects extra fields. Use deterministic transforms since a confirmed action
validates the stored input again before dispatch. The runtime supplies
the schema to the model, validates the JSON before review and only returns
the accepted parsed value. Invalid candidates consume generation attempts.
There is no partial output on failure. Async validation and transforms run before review,
so keep them free of side effects. Semantic review checks the model's
candidate against the evidence. Your application owns any transformation.

A typed RunResult keeps raw text and parsed output on the server. On success,
select the public JSON body explicitly. The same rule applies to the final
result of a streamed run.

```ts
if (turn.finishReason === 'completed') {
  return turn.toResponse({ serialize: ({ wines }) => ({ count: wines.length }) });
}
return turn.toResponse();
```

Return JSON synchronously from `serialize`. Await any async work before calling
`toResponse()`. The selected value goes in `data`. The runtime adds public accounting and the thread ID in `meta`. Ordinary text, errors and interrupts keep
their default responses. Request handlers use the configured reply projection. All projections must return plain JSON values. Undefined object fields are omitted. The response data itself and array entries must be defined. Convert dates to strings explicitly.
For application-defined terminal operations use [structured replies](structured.md).

For a [chat Action](conversations.md#actions-and-existing-tools) with an
`output` schema, return matching JSON from the tool's `reply` function,
for example `reply: result => JSON.stringify({ remaining: result.quantity })`.
The runtime validates this text directly.

## Observe one lifecycle

`stage.completed` reports each model attempt. `tool.completed.status`
distinguishes failure and confirmation. A pause ends with one
`run.completed` event whose status is `interrupted`. Only the trusted
RunResult and its HTTP projection contain the interrupt. See [events](api.md#observing-a-run).

### Pre-dispatch decisions

Server-side `onEvent` receives `tool.rejected` once per rejected proposal
batch, with a run ID and a reason only. Reasons include unavailable tools,
invalid arguments, multiple calls, a rejected review and exhausted budget.
No names or inputs are exposed to clients. A failure after dispatch uses
`tool.completed` instead. A failed attempt with no reliable count has
`usageStatus: 'unknown'` in `turn.usage.calls`. A partial count is a lower bound. A missing count contributes
zero to the total without implying a free request. Totals include retries and explicit adapter estimates. See [usage and cost sources](usage.md#read-the-provenance-of-a-charge).

## Delegate one public lookup

`asTool` lets a parent ask a read-only agent a separate question. Import it from `@agent-inside/core`.

```ts
const inventory = createAgent({ model, tools: { stock } });
const concierge = createAgent({
  model,
  tools: { inventory: asTool(inventory, { description: 'Look up public stock by SKU' }) },
});
```

Use explicit public Read tools that require no private services. The child receives the selected message and the parent's cancellation signal. It receives no conversation, attachments, credentials or application context. Its reviewed text returns as evidence. Only delegate questions that the child provider may see.

The parent reserves and settles usage once. Each child attempt keeps its own charge IDs and reports its parent and root IDs to the observer. The tighter token and timeout limits apply. Dispatch allowances include child tools. Runs containing a delegation serialize reads and permit at most three child invocations in total, one level deep. The child cannot have its own budget, authorization, model history or storage. Durable execution and standalone MCP binding reject these delegations.

### Delegate an action for approval

Let a child propose arguments for a single portable Action. The parent owns the durable approval. `asTool` infers the only action from the child. Use the same map key in the parent to preserve the stored command identity.

```ts
const stock = createAgent({ model, tools: { reserve } });
const parent = createAgent({
  model,
  tools: { reserve: asTool(stock, { description: 'Reserve stock' }) },
}).threads({ conversations }, { version: 'stock-v1' });
const thread = parent.startThread({ scope: [userId] });
const result = await thread.run('Reserve one bottle of red');
```

Use a shared store with `withLock`. Set `approval: 'required'` and supply a `preview` with a revision, summary and changes. Only a human decision on the stored operation can authorize a child write. For an authenticated parent, set `enabled` in the delegation options. The child receives no parent services, including on resume and reconciliation. Only use actions whose handlers can check their target without those services.

Show the confirmation to the user and [resume the parent thread](execution.md) with their decision. A new worker can reopen that thread with the same identity. It rechecks access and the exact command before claiming the write. No model runs on resume. Use the idempotency key and implement `reconcile` for uncertain outcomes. Change the parent execution version whenever the child contract changes. This mode excludes checkpoints, nested delegation and MCP binding.

### Delegation and shared tools

Keep business tools in a shared map. Add `asTool()` only to the agent's copy.
Both `bindTools` and MCP reject delegates because they require a parent run.

```ts
const tools = { stock };
const agent = createAgent({ model, tools: { ...tools, wine: asTool(wineAgent, { description: 'Search wines' }) } });
const mcp = createMcpServer({ name: 'inventory', version: '1', tools });
```

The child's `run.completed` reports its finish reason. The parent tool reports
`failed`, `cancelled`, `max_steps` or `budget_exceeded` for failed delegations.
Exception messages stay private.
