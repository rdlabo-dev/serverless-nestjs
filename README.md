# Agent Inside

**Build AI chat and an MCP server from the same tools.**

Ask for red bottles. The model picks blue. Both are valid SKUs, but only
one answers your question. Agent Inside can catch that mistake **before
your inventory API runs**.

## Watch a mistake get caught

Try the [offline demo](examples/offline.mjs) with Node.js 22.19+ and npm.
The model and reviewer are scripted. The inventory tool actually runs.
No API key or model requests are needed.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
npm run demo
```

```text
How many red bottles are in stock?
routine (rejected arguments) → routine (accept) → called stock → routine (accept)
12 red bottles in stock. · 25 tokens
Rejected blue before execution. Inventory reads: red
```

The 25 simulated tokens include the rejected attempt. The demo then answers
a follow-up, blocks an unconfirmed write and stops an over-budget request.

[Connect a model](#first-conversation) · [Try MCP offline](#try-it-offline) · [Developer guide](docs/README.md) · [API reference](docs/api.md)

## First conversation

For a live chat, install Core and the OpenRouter dependencies in your project.

```sh
npm install @agent-inside/core@0.1.0 'ai@^6.0.191' 'zod@^4.5.4' '@openrouter/ai-sdk-provider@^2.9.1' '@openrouter/sdk@^1.4.25'
```

Save this as `first.mjs`, set `OPENROUTER_API_KEY` on the server and run
`node first.mjs`. **This sends paid requests.** No repository files are needed.

```js
import { tool, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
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
if (first.finishReason !== 'completed') throw new Error(first.finishReason);
const next = await thread.run('If we use six of those, how many would remain?');
if (next.finishReason !== 'completed') throw new Error(next.finishReason);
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

## One stock lookup, two ways to use it

Run `npm run example:shared` after the demo. The [authenticated example](examples/shared.mjs)
registers the same [inventory tools](examples/support/staff-tools.mjs) for chat
and MCP. A signed-in user and a read-only token both get the same count.

In your app, derive the chat principal from your login session and forward
the original bearer token to `mcp.handle(request)`. [Configure Auth](packages/auth/README.md#define-your-policy)
with your HTTPS endpoint and durable token store. Both paths check current
permissions. A token can only narrow access.

### Reuse an existing login and permissions

You can share protected tools across chat and MCP without installing
`@agent-inside/auth`. Declare your own permission names with `definePermissions`.
For example, a notes app can use `notes.read` and keep its existing user IDs.
Implement Core's `AgentAuth` with your session and permission lookup. For MCP,
create the server without `auth`, authenticate each request in your middleware
and pass the same lookup result to `mcp.handle(request, { context, permissions })`.
Keep document ownership checks in the service. The [MCP guide](packages/mcp/README.md#connect-a-route)
also shows how to grant access by tool name.

## What the in-app agent handles

| What would you have to build?     | What Agent Inside does                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Choose a model for each request   | Jev estimates difficulty. Routing compares prices across eligible tiers and can escalate on retry.           |
| Catch a valid but wrong tool call | Review the tool and arguments before execution, retry within limits and check answers against evidence.        |
| Remember a long conversation      | Keep a [compact history and recent messages](docs/context.md) separately.                                      |
| Protect writes                    | Require your [approval check](docs/conversations.md#actions-and-existing-tools) before a declared action runs. |
| Track spending                    | [Count usage](docs/usage.md) across classification, generation, review, retries and compaction.                |

## Limitations

- **History can have gaps.** A missing page can hide a correction. Retry failed
  loads or ask the user to confirm the missing detail before acting. See
  [conversation history](docs/context.md).
- **Model results vary.** A live model can choose different tools or give
  different answers to the same request. A reviewer can accept an error.
  Check important claims against your own data, as in the [restaurant example](docs/restaurant.md).
- **Approval records consent to a specific write.** It cannot establish that
  the arguments are correct or that stock is still available. Show the exact
  change and [check permissions, record version and idempotency](docs/confirmation.md#define-the-action)
  when committing the write.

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
  F -->|Read result| C
  F -->|Action| L["Return the app reply or pause for confirmation"]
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
  stronger model to revise the answer.
- **Missing information?** Ask the user and wait for the next turn. Repeated
  rejected arguments without new evidence stop the loop.
- **Out of budget?** Once the limit is reached, the next call is blocked.
  An in-flight call can exceed the limit. [Usage](docs/usage.md) includes
  rejected attempts and reviews.

The [full decision flow](docs/architecture.md#the-turn-loop) covers repair and
stopping rules. See the [production checklist](docs/README.md#production-checklist)
for the checks your app still owns.

## Try it offline

After [setting up the demo](#watch-a-mistake-get-caught), run these examples
from the repository root. They use local data and need no API key.

| Start with | Run from the repository root | What to look for |
| --- | --- | --- |
| [Chat only](examples/example.mjs) | `npm run example` | The agent calls `stock` and answers with the count. |
| [MCP only](examples/mcp.mjs) | `npm run example:mcp` | The official client lists and calls `stock` without a model. |
| [Chat and MCP with shared tools](examples/support/inventory.mjs) | `npm run example && npm run example:mcp` | Both import the same `tools` map. Change the red count once and rerun both. |
| [Chat and MCP with shared permissions](examples/shared.mjs) | `npm run example:shared` | A signed-in user and a scoped token use the same inventory policy. |
| [Server and device history](examples/history.mjs) | `node examples/history.mjs` | Compare a fresh stock lookup with a prior answer retrieved after a page retry. |
| [Early reply and approval](examples/approval.mjs) | `node examples/approval.mjs` | Handle a shop selection prompt and an approval request in one typed client. Resume the write on the server. |
| [Restaurant order estimate](examples/restaurant/) | `node examples/restaurant/index.mjs` | Check an order estimate over HTTP and MCP with separate business and token budgets. |

For a server integration, try the [Workers AI handler with Hono](docs/providers/cloudflare.md#use-the-handler-with-hono)
or the [NestJS inventory demo](examples/serverless-nestjs/README.md#inventory-demo).
Both guides include a local check with scripted model responses.

The [authenticated example](#one-stock-lookup-two-ways-to-use-it) prints the following counts.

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
from the tool. Run `npm run playground` and enter `red` or `blue`, then `/new` to start
over or `/exit` to quit. The [offline fixture](examples/support/local-provider.mjs)
accepts literal SKUs, always approves and simulates token counts.

For natural language, set the corresponding server key and explicitly run
`npm run playground -- --openrouter` or `npm run playground -- --vercel`.
These modes **make paid requests**. Try “How many red bottles?” followed by
“If we use six of those, how many remain?”

### Install in another project

Install only the packages you use. MCP, NestJS and OpenTelemetry require the
same exact version of Core. For a custom provider, start with Core alone.

```sh
npm install @agent-inside/core@0.1.0
```

| Entry point | Agent Inside packages | Additional dependencies |
| --- | --- | --- |
| Chat with a custom provider | [Core](packages/core/) | None |
| Workers AI | Core | `zod@^4.5.4` |
| Chat with AI SDK models | Core | `ai@^6.0.191 zod@^4.5.4` |
| MCP only | Core, [MCP](packages/mcp/) | `zod@^4.5.4` |
| Chat and MCP | Core, MCP | `zod@^4.5.4`, plus `ai@^6.0.191` for SDK models |
| Shared permissions with your own login | Core, MCP | `zod@^4.5.4` and [your existing login](#reuse-an-existing-login-and-permissions) |
| Built-in personal tokens or OAuth integration | Add [Auth](packages/auth/) | See the [auth guide](packages/auth/) |
| NestJS injection | Core, [NestJS](packages/nestjs/) | `@nestjs/common@^12.0.0`, plus peers for your provider |
| OpenTelemetry | Core, [OTel](packages/otel/) | `@opentelemetry/api@^1.10.0` |

For an offline chat in another project, install Core, the AI SDK and Zod. Copy `examples/example.mjs` and `examples/support/`
from this checkout, preserving the paths. Run `node examples/example.mjs red`
and expect `red: 12 bottles`. With the same dependencies, copy and run
[`history.mjs`](examples/history.mjs) or [`approval.mjs`](examples/approval.mjs)
under `examples/`. For approval and the [restart walkthrough](docs/conversations.md#persist-a-conversation),
also copy `examples/file-threads.mjs`.

To run the authenticated example in another project, copy `examples/shared.mjs`
and `examples/support/` into the same paths there. The MCP client is a demo dependency.

```sh
npm install @agent-inside/core@0.1.0 @agent-inside/mcp@0.1.0 @agent-inside/auth@0.1.0 \
  'ai@^6.0.191' 'zod@^4.5.4' @modelcontextprotocol/client@2.5.0
node examples/shared.mjs shortage
```

Copy `examples/playground.mjs` as well for `node examples/playground.mjs --shared shortage`.

Check [provider dependencies](docs/providers/README.md)
when selecting a model connection. See the [public API boundary](docs/README.md#public-api-boundary)
before choosing a lower-level entry point.

Already using the AI SDK? [Start with one model](docs/providers/README.md#ai-sdk)
for routing, generation and review. For a server with signed-in users,
[bind each conversation to its owner](docs/http.md#share-one-agent) before
accepting thread IDs from clients.

## Choose a provider

Import `createAgent` from `@agent-inside/core` for Workers AI and custom transports.
For AI SDK models, including OpenRouter and Vercel, import `createAgent` from
`@agent-inside/core/ai-sdk`.
All connections use the same tools and thread methods. The first three include Jev for classification and
review, plus three model tiers. Follow one guide for credentials and setup.

| Connection                                      | Provider                                            |
| ----------------------------------------------- | --------------------------------------------------- |
| [OpenRouter](docs/providers/openrouter.md)            | `openRouter(key)`                                   |
| [Vercel AI Gateway](docs/providers/vercel.md)         | `vercelGateway(key)`                                |
| [Cloudflare Workers AI](docs/providers/cloudflare.md) | `workersProvider(env.AI, env.GATEWAY_ID)`           |
| [Your AI SDK models](docs/providers/README.md#ai-sdk)  | `aiSdk(model)` or `{ models, jev }` |

For portable tools, declare a `ToolKind`. To use an existing AI SDK tool or
omit the AI SDK dependency, see [provider capabilities](docs/providers/README.md).

### Confirm a write or get typed data

For writes, [pause for confirmation](docs/confirmation.md) and use
`thread.resume({ interruptId, approved })` to decide the exact reviewed action.
The runtime rechecks permissions and returns the [Action reply](docs/conversations.md#actions-and-existing-tools)
without another model call.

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
[the authenticated example](#one-stock-lookup-two-ways-to-use-it) above.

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

This repository began as [Serverless NestJS](examples/serverless-nestjs/) in 2018.
It became home to Agent Inside in 2026. The NestJS example remains maintained.

- [Rust core](runtime/turn/) shares turn decisions across language bindings. The published packages still use TypeScript during migration.
- [Core](packages/core/) contains the TypeScript runtime, portable tools, provider adapters and contract tests.
- [MCP](packages/mcp/) serves portable tools over Streamable HTTP.
- [Auth](packages/auth/) shares application permissions across chat sessions and MCP credentials.
- [Examples](examples/) run against the local workspace. [Guides](docs/) cover integration and deployment.
- [Evaluation](eval/) compares behavior offline by default.

Run the [offline conformance suite](test/README.md) with `npm run conformance`. Run `npm run verify` from the repository root. See [Contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).

## Releases

See the [changelog](CHANGELOG.md) for release notes. Maintainers run
`npm run release -- patch` from the reviewed main commit to publish all five
packages and the GitHub release. See the [release checklist](CONTRIBUTING.md#publish-a-stable-release).
