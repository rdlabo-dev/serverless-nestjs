# Agent Inside

**Build AI chat and an MCP server from the same tools.**

> Originally [Serverless NestJS](examples/serverless-nestjs/) (2018),
> this repository became home to Agent Inside in 2026.
> The original NestJS example remains available and maintained.

Define your business logic and permissions once. Your app can answer questions
in chat and let external AI clients call the same operations over MCP.

```ts
import { createAgent } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { createAuth } from '@agent-inside/auth';

const auth = createAuth({ permissions, authorize, resource, storage: tokenStore });
const agent = createAgent({ provider, tools, auth });
const mcp = createMcpServer({ name: 'inventory', version: '1.0.0', tools, auth });
```

[Try both offline](#try-it-offline) · [Shared example](examples/shared.mjs) · [Define tools and permissions](packages/auth/README.md#define-your-policy)

## One stock lookup, two ways to use it

Register the tools and policy above once at startup. For chat, your app
identifies the user from its login session. For MCP, the server authenticates
a personal token against the HTTPS endpoint (`resource`) and token store
(`tokenStore`). For durable chat history and quotas, pass `storage: { conversations, usage }` separately to `createAgent`. Both paths call `authorize` to resolve current access and
request-scoped services. A token can only narrow that access.

```ts
// Chat handler. Derive principal from the session and validate the message first.
const turn = await agent.run(message, { principal, threadId });
return turn.toResponse();
```

```ts
// MCP handler. Forward the original HTTP request including its bearer token.
return mcp.handle(request);
```

Use either entry point independently. [Core](packages/core/README.md) runs the
chat model, reviews tool calls and manages conversations. With [MCP](packages/mcp/README.md)
the external client runs the model. No agent or provider is needed on the server.
See [Auth](packages/auth/README.md) for OAuth, personal tokens and Cloudflare Workers.

The standalone examples use tools without declared permissions. An agent
without `auth` allows all such tools by default. For [manual MCP authorization](packages/mcp/README.md),
the server supplies `context` and one grant per request. Use `allowedTools`
for tools without permission declarations or `permissions` for protected tools.
Each mode exposes only its own group.

## What the in-app agent handles

| What would you have to build?     | What Agent Inside does                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Choose a model for each request   | Jev estimates difficulty. Routing uses available pricing and past outcomes to choose a suitable tier.          |
| Catch a valid but wrong tool call | Review the tool and arguments before execution, retry within limits and check answers against evidence.        |
| Remember a long conversation      | Keep a [compact history and recent messages](docs/context.md) separately.                                      |
| Protect writes                    | Require your [approval check](docs/conversations.md#actions-and-existing-tools) before a declared action runs. |
| Track spending                    | [Count usage](docs/usage.md) across classification, generation, review, retries and compaction.                |

Your app enforces permissions and business rules. Review can make mistakes.
[See the boundary in the restaurant app](docs/restaurant.md).

[Agent loop](#how-the-agent-loop-works) · [Try it offline](#try-it-offline) · [Connect a provider](#choose-a-provider) · [Use it in a server](#serve-a-request) · [API reference](docs/api.md) · [Developer guide](docs/README.md)

## How the agent loop works

One `agent.run()` is a turn. A turn can take several model calls. Suppose the
user asks for **red** bottles and the model proposes `stock({ sku: 'blue' })`.
Both colors pass the schema. Jev checks the proposal against the conversation
**before your inventory API runs**.

```mermaid
flowchart TD
  A["Question + compact history + recent messages"] --> B["Jev estimates difficulty"]
  B --> C["Selected model proposes a tool call or an answer"]
  C --> D{"What did it propose?"}
  D -->|Tool call| E{"Allowed tool, valid input and Jev approval?"}
  E -->|Yes| F["Run the tool with app permissions and any required approval"]
  F -->|Evidence| C
  D -->|Answer| G{"Does Jev accept it given the evidence?"}
  G -->|Yes| H["Return the reviewed answer, usage and trace"]
  E -->|No| I{"Can we recover within limits?"}
  G -->|No| I
  I -->|Yes| J["Correct the request or change model tier"]
  J --> C
  I -->|No| K["Stop and report usage"]
```

- **Wrong argument?** Retry at the same tier. In the [offline demo](#watch-a-mistake-get-caught),
  only the corrected red lookup reaches the app.
- **Right data, wrong reasoning?** Reuse the evidence. The loop can move to a
  stronger model without repeating a completed write.
- **Missing information?** Ask the user and wait for the next turn. Repeated
  rejected arguments without new evidence stop the loop.
- **Out of budget?** Once the limit is reached, the next call is blocked.
  An in-flight call can exceed the limit. [Usage](docs/usage.md) includes
  rejected attempts and reviews.

The [full decision flow](docs/architecture.md#the-turn-loop) covers repair and
stopping rules. See the [production checklist](docs/README.md#production-checklist)
for the checks your app still owns.

## Try it offline

Use Node.js 22 (22.19.0 or later) and npm from the repository root. This preview runs from source.
These commands need no API key and send no model requests.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
npm run example:shared
npm run example
npm run example:mcp
npm run playground
```

[The shared example](examples/shared.mjs) runs a session and a personal token
against the same inventory. The official MCP client connects in memory.

```text
Chat: red: 12 bottles
MCP: red: 12 bottles
```

Try a second read with `npm run example:shared -- shortage`. Both paths
return `{"sku":"red","missing":8}` for a target of 20 bottles.
To try your own lookup, add a read beside `shortage` in
[staff-tools.mjs](examples/support/staff-tools.mjs) and pass its name after `--`.
The offline model sends `{ sku: 'red' }` to the selected read. Both reads require
`inventory.read`. The MCP token grants only that permission.

Use `npm run playground -- --shared shortage` to try the same read interactively
with literal SKUs. For natural language, `npm run playground -- --shared --openrouter`
or `npm run playground -- --shared --vercel` sends **paid requests** with the
shared tools. Use synthetic data only. The example signs in as a demo user.
For a separate project, install the [provider dependencies](docs/providers/README.md) first.

Run the standalone examples with `npm run example` for chat or
`npm run example:mcp` for MCP. [The chat example](examples/example.mjs) prints `red: 12 bottles`. Change 12 to 24
in [inventory.mjs](examples/support/inventory.mjs) and run it again. The answer comes
from the tool. In the playground enter `red` or `blue`, then `/new` to start
over or `/exit` to quit. The [offline fixture](examples/support/local-provider.mjs)
accepts literal SKUs, always approves and simulates token counts.

For natural language, set the corresponding server key and explicitly run
`npm run playground -- --openrouter` or `npm run playground -- --vercel`.
These modes **make paid requests**. Try “How many red bottles?” followed by
“If we use six of those, how many remain?”

### Install in another project

This source preview is unpublished. Run `npm pack --workspaces` after
`npm ci` and install the resulting tarballs in your project. Choose the packages you need.

| Entry point | Install alongside the tarballs |
| --- | --- |
| Chat and authenticated MCP | Core, MCP and Auth with `ai@6` and `zod@4` |
| Shared demo | Copy `examples/shared.mjs`, `examples/playground.mjs` and `examples/support/`. Install the three tarballs above and `npm install ai@6 zod@4 @modelcontextprotocol/client@2.5.0`. Run `node examples/shared.mjs shortage`. |
| In-app agent | Core with `ai@6` and `zod@4` |
| External MCP service | MCP and Core with `zod@4`. Import tools from `@agent-inside/core/tools`. No AI SDK is needed. |
| Structured replies without the AI SDK | Core with `zod@4`. Import from `@agent-inside/core/structured`. |

Add Auth for the permissioned examples above. Check [provider dependencies](docs/providers/README.md)
when selecting a model connection. See the [public API boundary](docs/README.md#public-api-boundary)
before choosing a lower-level entry point.

Already using the AI SDK? [Start with one model](docs/providers/README.md#ai-sdk)
for routing, generation and review. For a server with signed-in users,
[bind each conversation to its owner](docs/http.md#share-one-agent) before
accepting thread IDs from clients.

### Watch a mistake get caught

Run `npm run demo` for a reproducible example with its own inventory.
The [scripted model](examples/support/scripted-provider.mjs) asks for **blue** when you asked
for **red**. The reviewer flags the arguments. The real loop tries again,
and the inventory tool only sees red.

```text
How many red bottles are in stock?
routine (rejected arguments) → routine (accept) → called stock → routine (accept)
12 red bottles in stock. · 25 tokens
Rejected blue before execution. Inventory reads: red
```

The 25 simulated tokens include the rejected attempt. The demo then uses
history for a follow-up, selects a stronger model, blocks an unconfirmed
write, and stops a request with an exhausted budget. The [walkthrough](examples/offline.mjs) scripts both
generation and review so you can inspect the behavior reproducibly.

## Choose a provider

Use the same `createAgent({ provider, tools })` and `thread.run(message)`
with each connection. The first three include Jev for classification and
review, plus three model tiers. Follow one guide for credentials and setup.

| Connection                                      | Provider                                            |
| ----------------------------------------------- | --------------------------------------------------- |
| [OpenRouter](docs/providers/openrouter.md)            | `openRouter(key)`                                   |
| [Vercel AI Gateway](docs/providers/vercel.md)         | `vercelGateway(key)`                                |
| [Cloudflare Workers AI](docs/providers/cloudflare.md) | `workersProvider(env.AI, env.GATEWAY_ID)`           |
| [Your AI SDK models](docs/providers/README.md#ai-sdk)  | `aiSdk(model)` or `{ models, jev }` |

For portable tools, declare a `ToolKind`. To use an existing AI SDK tool or
omit the AI SDK dependency, see [provider capabilities](docs/providers/README.md).

## First conversation

After installing the Core tarball, install the peers for this OpenRouter example.

```sh
npm install 'ai@^6.0.191' zod@4 '@openrouter/ai-sdk-provider@^2.9.1' '@openrouter/sdk@^1.4.25'
```

Save the following as `first.mjs`.
Set `OPENROUTER_API_KEY` on the server and run `node first.mjs`. This example
makes paid requests. [TypeScript setup](docs/README.md#typescript-setup) is available
for applications using strict types.

```js
import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { openRouter } from '@agent-inside/core/openrouter';
import { z } from 'zod';

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error('Set OPENROUTER_API_KEY');
const provider = openRouter(key);

const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }) => ({ sku, count: sku === 'red' ? 12 : 0 }),
});

const agent = createAgent({ provider, tools: { stock } });
const thread = agent.startThread();

const first = await thread.run('How many bottles of SKU red are in stock?');
const next = await thread.run('If we use six of those, how many would remain?');
console.log(first.text, next.text);
console.log(first.usage.totalTokens, first.trace);
```

Expect **12 bottles** followed by **6 remaining**. Wording varies.
Look for a `tool` entry named `stock` in `first.trace` to verify the lookup.
Each `startThread()` creates a separate conversation. Reuse that thread for
follow-ups and send only the new message. Never share one thread across users.
The default store keeps the last 100 saved chats in memory. Use a
[persistent store](docs/conversations.md#persist-a-conversation) across restarts.

Replace the sample stock count with an authorized API call. Reads must be
safe to repeat. For writes, [require confirmation](docs/conversations.md#actions-and-existing-tools).

### Confirm a write or get typed data

For writes, [pause for confirmation](docs/confirmation.md) and use
`thread.resume({ interruptId, approved })` to decide the exact reviewed action.
The runtime checks permissions again and skips inference by default. With checkpoints enabled,
approval can start a separately billed answer after the write.

See [execution controls](docs/execution.md) for recovery, steering, cancellation and parallel reads.

For a typed answer, pass a schema and [per-run limits](docs/invocation.md).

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
  provider,
  tools,
  onEvent(event) {
    if (event.type === 'tool.completed') {
      console.log(event.runId, event.name, event.status, event.durationMs);
    }
  },
});
```

[Event and trace fields](docs/api.md#observing-a-run) exclude messages and tool data.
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

[Streaming contract](docs/api.md#streaming) · [Share tools without an agent](docs/tools.md#portable-tools) · [Control action output](docs/conversations.md#actions-and-existing-tools)

## Serve a request

This example uses manual authorization for chat only. For a shared policy, use
[the authenticated handlers](#one-stock-lookup-two-ways-to-use-it) above.

**Once at server startup**, define the tools and connect storage. Handlers
receive their private services at execution time.

```js
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: async ({ sku }, { context }) => ({ sku, count: await context.inventory.count(sku) }),
});
const agent = createAgent({ provider, tools: { stock }, storage });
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
[allowed tools](docs/http.md#per-user-tool-permissions) makes the previous
ID return HTTP 404 before inference. Start a fresh chat when access changes. By default, the request budget covers all chats
in that scope. Use durable conversation and usage stores across workers.

[Server example](examples/server.mjs) · [Typed request context](docs/http.md#share-one-agent) · [Storage and concurrency](docs/conversations.md#continue-a-thread)

## Repository

- [Core](packages/core/) contains the TypeScript runtime, portable tools, provider adapters and contract tests.
- [MCP](packages/mcp/) serves portable tools over Streamable HTTP.
- [Auth](packages/auth/) shares application permissions across chat sessions and MCP credentials.
- [Examples](examples/) run against the local workspace. [Guides](docs/) cover integration and deployment.
- [Evaluation](eval/) compares behavior offline by default.

Run the [offline conformance suite](test/README.md) with `npm run conformance`. Run `npm run verify` from the repository root. See [Contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).
