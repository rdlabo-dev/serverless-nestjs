# Run options

[API reference](api.md) · [Type-checked example](invocation.mts) · [Confirmation](confirmation.md)

## Set ceilings once, narrow them for a request

```ts
const agent = createAgent({
  provider,
  tools,
  limits: { maxSteps: 5, maxTokens: 10000, maxRetries: 1, timeoutMs: 30000 },
});

const turn = await agent.run(message, {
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
| `maxSteps` | Generation attempts including drafts, corrections and transport retries. |
| `maxTokens` | Admission across classification, generation, review and compaction. Zero disables model work. The last in-flight response may cross the threshold and is billed in full. |
| `maxOutputTokens` | Per-generation provider cap, including summary generation. Custom direct transports must declare and implement support. |
| `maxRetries` | Recovery attempts across retryable generation failures, default one. Zero disables transport recovery. Review corrections still count against steps. |
| `timeoutMs` | Cooperative deadline starting before queueing. The first deadline or caller cancellation wins. |

To compare providers, set the same explicit `maxSteps`. Default generation
allowances vary by execution path. A workflow that reads two sources and
then writes an answer needs at least three generation attempts if each
read is proposed separately. A correction can consume another attempt.
Parallel reads can execute concurrently after individual reviews. Those
reviews run sequentially and also consume tokens.

Steps, output caps and timeouts are positive safe integers. Timeouts must
fit a signed 32-bit timer. See [parallel reads](execution.md) for the positive integer `maxParallelReads`. Other limits allow zero. Use `limits.maxSteps` and `limits.maxTokens` at startup or per request. Misplaced limits are rejected before inference. A limit never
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

### What completion guarantees

`finishReason: 'completed'` means the runtime produced a reply. HTTP 200
alone does not establish a booking, payment or other business outcome.
The provider proposes calls and text. Review checks proposals against the
request and evidence. Only the host can authorize and commit a write.
The runtime records the local outcome in the tool trace.

| Local outcome | Meaning |
| --- | --- |
| Action completed | The approved handler returned successfully. The host must signal failure by throwing. |
| Confirmation required | Approval returned false. The handler never ran. |
| Proposal prepared | A proposal changes no business state. |
| Interrupted | Approval is pending. Resume with the matching decision. |
| Handler threw | The outcome may be unknown. Reconcile before retrying. |

For a proposal or an unapproved Action the runtime returns a fixed
no-action notice without asking the model to describe the outcome.
A required structured answer still needs schema validation.
For executed Actions, generated explanations can be inaccurate. Use
the host record to check that the whole request was fulfilled.
If no operation reached local dispatch, there is no receipt. Free-form
text can still claim an operation occurred. Do not use it to trigger
a subsequent write or to mark an order as placed.

For text runs, the AI SDK and Workers keep the accepted answer after a write. If a local
Action completes on the last step or reply generation fails afterwards,
both return `Action completed.` with `finishReason: 'completed'` and HTTP 200.
This receipt confirms only that Action. It uses no additional inference.
A Read or a provider-reported result cannot establish that a write succeeded.
If approval returns `false`, the reply says
`Confirmation required. No action taken.`

Cancellation, timeouts, budget stops and required structured output keep
their own contracts. A failed run can still contain a completed write.
Check the Action's tool entry in the server-side `trace` before retrying.
Failed generation attempts retain their trace entries and reported usage.
An exception from the Action itself leaves its outcome uncertain.

A paused action ends the run. By default, resuming returns a deterministic text receipt.
With [checkpoints](execution.md), approval can start a separately metered
answer. Supply the original budget account and updated balances.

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
const inventory = createAgent({ provider, tools: { stock } });
const concierge = createAgent({
  provider,
  tools: { inventory: asTool(inventory, { description: 'Look up public stock by SKU' }) },
});
```

Use explicit public Read tools that require no private services. The child receives the selected message and the parent's cancellation signal. It receives no conversation, attachments, credentials or application context. Its reviewed text returns as evidence. Only delegate questions that the child provider may see.

The parent reserves and settles usage once. Each child attempt keeps its own charge IDs and reports its parent and root IDs to the observer. The tighter token and timeout limits apply. Dispatch allowances include child tools. Runs containing a delegation serialize reads and permit at most three child invocations in total, one level deep. The child cannot have its own budget, authorization, model history or storage. Durable execution and standalone MCP binding reject these delegations.

### Delegate an action for approval

Let a child propose arguments for a single portable Action. The parent owns the durable approval. Both catalogs must use the same action name.

```ts
const stock = createAgent({ provider, tools: { reserve } });
const parent = createAgent({
  provider,
  tools: { reserve: asTool(stock, { action: 'reserve', description: 'Reserve stock' }) },
  storage: { conversations },
  execution: { interrupts: true, version: 'stock-v1' },
});
const thread = parent.startThread({ scope: [userId] });
const result = await thread.run('Reserve one bottle of red');
```

Use a shared store with `withLock`. Require a confirmation summary and resource version from `approve`. A boolean cannot authorize a child write. For an authenticated parent, include `permissions` in the delegation options. The child receives no parent services, including on resume and reconciliation. Only use actions whose handlers can check their target without those services.

Show the confirmation to the user and [resume the parent thread](execution.md) with their decision. A new worker can reopen that thread with the same identity. It rechecks access and the exact command before claiming the write. No model runs on resume. Use the idempotency key and implement `reconcile` for uncertain outcomes. Change the parent execution version whenever the child contract changes. This mode excludes checkpoints, nested delegation and MCP binding.

### Delegation and shared tools

Keep business tools in a shared map. Add `asTool()` only to the agent's copy.
Both `bindTools` and MCP reject delegates because they require a parent run.

```ts
const tools = { stock };
const agent = createAgent({ provider, tools: { ...tools, wine: asTool(wineAgent, { description: 'Search wines' }) } });
const mcp = createMcpServer({ name: 'inventory', version: '1', tools });
```

The child's `run.completed` reports its finish reason. The parent tool reports
`failed`, `cancelled`, `max_steps` or `budget_exceeded` for failed delegations.
Exception messages stay private.
