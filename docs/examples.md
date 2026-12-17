# Examples

Start with [a table for four](install.md#ask-about-a-table) to use your own model.
Use the examples below to check specific behavior before connecting real data.

## Python

With [the Python package installed](python.md), run these offline examples from the repository root.

- [Inventory](../examples/python/inventory.py) · `python -I examples/python/inventory.py` reads two stock counts from SQLite.
- [Recovery](../examples/python/recovery.py) · `python -I examples/python/recovery.py` resumes a reservation without repeating the write.

## TypeScript

Run `npm ci` at the repository root. The examples in this table use local data and scripted model responses.

| Start with | Run from the repository root | What to look for |
| --- | --- | --- |
| [Music library](../examples/typescript/music.mjs) | `node examples/typescript/music.mjs` | Two listeners ask the same question. Chat and MCP each return the current listener’s last saved song. |
| [Chat only](../examples/typescript/example.mjs) | `npm run example` | The agent calls `stock` and answers with the count. |
| [MCP only](../examples/typescript/mcp.mjs) | `npm run example:mcp` | The official client lists and calls `stock` without a model. |
| [Chat and MCP with shared tools](../examples/typescript/support/inventory.mjs) | `npm run example && npm run example:mcp` | Both import the same `tools` map. Change the red count once and rerun both. |
| [Chat and MCP with shared permissions](../examples/typescript/shared.mjs) | `npm run example:shared` | A signed-in user and a scoped token use the same inventory policy. |
| [Server and device history](../examples/typescript/history.mjs) | `node examples/typescript/history.mjs` | Compare a fresh stock lookup with a prior answer retrieved after a page retry. |
| [Early reply and approval](../examples/typescript/approval.mjs) | `node examples/typescript/approval.mjs` | Handle a shop selection prompt and an approval request in one typed client. Resume the write on the server. |
| [Restaurant order estimate](../examples/typescript/restaurant/) | `node examples/typescript/restaurant/index.mjs` | Check an order estimate over HTTP and MCP with separate business and token budgets. |

For a server integration, try the [Workers AI handler with Hono](providers/cloudflare.md#use-the-handler-with-hono)
or the [NestJS inventory demo](../examples/typescript/serverless-nestjs/README.md#inventory-demo).
Both guides include a local check with scripted model responses.

The [authenticated example](../examples/typescript/shared.mjs) prints the following counts.

```text
Chat: red: 12 bottles
MCP: red: 12 bottles
```

Try a second read with `npm run example:shared -- shortage`. Both paths
return `{"sku":"red","missing":8}` for a target of 20 bottles.
To try your own lookup, add a read beside `shortage` in
[staff-tools.mjs](../examples/typescript/support/staff-tools.mjs) and pass its name after `--`.
The offline model sends `{ sku: 'red' }` to the selected read. Both reads require
`inventory.read`. The MCP token grants only that permission.

Use `npm run playground -- --shared shortage` to try the same read interactively
with literal SKUs. For natural language, `npm run playground -- --shared --openrouter`
or `npm run playground -- --shared --vercel` sends **paid requests** with the
shared tools. Use synthetic data only. The example signs in as a demo user.
For a separate project, install the [provider dependencies](providers/README.md) first.

Run the standalone examples with `npm run example` for chat or
`npm run example:mcp` for MCP. [The chat example](../examples/typescript/example.mjs) prints `red: 12 bottles`. Change 12 to 24
in [inventory.mjs](../examples/typescript/support/inventory.mjs) and run it again. The answer comes
from the tool. Run `npm run playground` and enter `red` or `blue`, then `/new` to start
over or `/exit` to quit. The [offline fixture](../examples/typescript/support/local-provider.mjs)
accepts literal SKUs, always approves and simulates token counts.

For natural language, set the corresponding server key and explicitly run
`npm run playground -- --openrouter` or `npm run playground -- --vercel`.
These modes **make paid requests**. Try “How many red bottles?” followed by
“If we use six of those, how many remain?”

## Inspect a correction

Run `npm run demo` from the checkout. The scripted model proposes blue even though the question asks for red. The reviewer asks for a correction before the inventory tool runs.

```text
How many red bottles are in stock?
routine (rejected arguments) → routine (accept) → called stock → routine (accept)
12 red bottles in stock. · 25 tokens
Rejected blue before execution. Inventory reads: red
```

The 25 simulated tokens include the rejected attempt. The demo then answers
a follow-up, blocks an unconfirmed write and stops an over-budget request.

## Confirm a write or get typed data

Continue with the [first conversation](../README.md#first-conversation). For writes, [pause for confirmation](confirmation.md) and use
`thread.resume({ interruptId, approved })` to decide the exact reviewed action.
The runtime rechecks permissions and returns the [Action reply](conversations.md#actions-and-existing-tools)
without another model call.

See [execution controls](execution.md) for recovery, steering, cancellation and parallel reads.

For a typed answer, pass a schema and [per-run limits](invocation.md).

```ts
const result = await thread.run('How many red bottles remain?', {
  output: z.object({ remaining: z.number().int() }),
  limits: { maxSteps: 4, maxTokens: 2000 },
});
if (result.finishReason === 'completed') console.log(result.output.remaining);
```

### Observe the loop

Run `npm run demo` offline. Each review points to the generation it checked.
The first attempt selects blue, the reviewer requests an argument correction,
and only the red lookup runs. The same events work in your application.

```ts
const agent = createAgent({
  model,
  tools,
  onEvent(event) {
    if (event.type === 'tool.completed') {
      console.log(event.runId, event.name, event.status, event.durationMs);
    }
  },
});
```

[Event and trace fields](api.md#observing-a-run) exclude messages and tool data.
Keep authorization and confirmation checks in your policy and tools.

### Watch a turn

`runStreamed()` streams execution progress. Only the reviewed final answer is returned to the user.
Draft text and token deltas stay out of the progress stream.

```js
const { events, result } = thread.runStreamed('How many blue bottles?');
for await (const event of events) console.log(event.type);
const turn = await result;
if (turn.finishReason === 'completed') console.log(turn.text);
```

[Streaming contract](api.md#streaming) · [Share tools without an agent](tools.md#portable-tools) · [Control action output](conversations.md#actions-and-existing-tools)

## Serve a request

This example uses manual authorization for chat only. For a shared policy, use
[the authenticated example](../examples/typescript/shared.mjs).

**Once at server startup**, define the tools and connect storage. Handlers
receive their private services at execution time.

```js
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: async ({ sku }, { context }) => ({ sku, count: await context.inventory.count(sku) }),
});
const agent = createAgent({ model, tools: { stock }, storage });
```

**On each authenticated request**, pass the authorized inventory service,
the owner of this chat and the current allowance. Serialize requests per chat before reading the session ID, including the first turn. Validate the message first. The client sends only
`{ "message": "..." }`.

```js
const turn = await agent.run(message, {
  signal: request.signal,
  scope: [tenantId, userId],
  threadId: session.threadId,
  context: { inventory },
  allowedTools: user.canReadStock ? ['stock'] : [],
  budget: { limitTokens, usedTokens },
});
if (turn.finishReason === 'completed' || turn.finishReason === 'interrupted') session.threadId = turn.threadId;
if (turn.errorCode === 'thread_not_found') delete session.threadId;
return turn.toResponse();
```

Omit `threadId` for a new conversation. A different owner or a change to
[allowed tools](http.md#per-user-tool-permissions) makes the previous
ID return HTTP 404 before inference. Start a fresh chat when access changes. By default, the request budget covers all chats
in that scope. Use durable conversation and usage stores across workers.

[Server example](../examples/typescript/server.mjs) · [Typed request context](http.md#share-one-agent) · [Storage and concurrency](conversations.md#continue-a-thread)
