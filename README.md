# Agent Inside

**You write the tools. Agent Inside runs the agent.**

Define your tools and permissions once. Choose the entry point your app needs.

Both examples use the same [permissioned tools and authorization policy](packages/auth/README.md#define-your-policy).
The app supplies a trusted `principal` from its login session. MCP authenticates
the caller from the request using OAuth or a personal token.

## Add an in-app agent

Use [Core](packages/core/README.md) when your app runs the model and answers the user.
Try it offline with `npm run example` after installing the workspace.

```ts
import { createAgent } from '@agent-inside/core';

const agent = createAgent({ provider, tools, auth });
const turn = await agent.run('How many red bottles are in stock?', { principal });
console.log(turn.text, turn.usage.totalTokens);
```

## Serve tools to an external AI

Use [MCP](packages/mcp/README.md) when the client runs the model. No agent or model
provider is needed. Try `npm run example:mcp` for a local client and server.

```ts
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'inventory', version: '1.0.0', tools, auth });
app.all('/mcp', c => mcp.handle(c.req.raw));
```

See [authorization](packages/auth/README.md) for tool permissions, personal tokens,
OAuth and Cloudflare Workers. Either entry point can use the same protected tools.
For unmarked tools, MCP requires a server-supplied `allowedTools` list on every
manual request. An agent without auth allows all unmarked tools by default.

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

[Agent loop](#how-the-agent-loop-works) · [Try it offline](#try-it-offline) · [Connect a provider](#choose-a-provider) · [Use it in a server](#serve-a-request) · [API reference](docs/api.md) · [Developer guide](GUIDE.md)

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
stopping rules. See the [production checklist](GUIDE.md#production-checklist)
for the checks your app still owns.

## Try it offline

Use Node.js 22 and npm from the repository root. This preview runs from source.
These commands need no API key and send no model requests.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
npm run example
npm run playground
```

[The example](examples/example.mjs) prints `red: 12 bottles`. Change 12 to 24
in [inventory.mjs](examples/inventory.mjs) and run it again. The answer comes
from the tool. In the playground enter `red` or `blue`, then `/new` to start
over or `/exit` to quit. The [offline fixture](examples/local-provider.mjs)
accepts literal SKUs, always approves and simulates token counts.

For natural language, set the corresponding server key and explicitly run
`npm run playground -- --openrouter` or `npm run playground -- --vercel`.
These modes **make paid requests**. Try “How many red bottles?” followed by
“If we use six of those, how many remain?”

### Watch a mistake get caught

Run `npm run demo` for a reproducible example with its own inventory.
The [scripted model](examples/scripted-provider.mjs) asks for **blue** when you asked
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
| [OpenRouter](examples/openrouter.md)            | `openRouter(key)`                                   |
| [Vercel AI Gateway](examples/vercel.md)         | `vercelGateway(key)`                                |
| [Cloudflare Workers AI](examples/cloudflare.md) | `workersProvider(env.AI, env.GATEWAY_ID)`           |
| [Your AI SDK models](docs/providers.md#ai-sdk)  | `{ models: { routine, reasoning, advanced }, jev }` |

For portable tools, declare a `ToolKind`. To use an existing AI SDK tool or
omit the AI SDK dependency, see [provider capabilities](docs/providers.md).

## First conversation

After the local install above, save this as `first.mjs`.
Set `OPENROUTER_API_KEY` on the server and run `node first.mjs`. This example
makes paid requests. [TypeScript setup](GUIDE.md#typescript-setup) is available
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

**Once at server startup**, define the tools and connect storage. Handlers
receive their private services at execution time.

```js
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }, { context }) => context.inventory.count(sku),
});
const agent = createAgent({ provider, tools: { stock }, storage });
```

**On each authenticated request**, pass the authorized inventory service,
the owner of this chat and the current allowance. Validate the message first. The client sends only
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
if (turn.finishReason === 'completed') session.threadId = turn.threadId;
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
- [Auth](packages/auth/) connects token verification and application permissions to MCP.
- [Examples](examples/) run against the local workspace. [Guides](docs/) cover integration and deployment.
- [Evaluation](eval/) compares behavior offline by default.

Run `npm run verify` from the repository root. See [Contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).
