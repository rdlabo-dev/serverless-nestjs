# Use Agent Inside in your Node.js app

Start with a function you already trust. Here a restaurant's booking screen
asks for a party size and shows the available times. The assistant can use
the same lookup, including when a guest changes the party size mid-conversation.

## Ask about a table

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

If you have a [model connection](providers/README.md), keep it and replace
the sample `venue` with your own service. For an AI SDK model, use
[the AI SDK adapter](providers/README.md#ai-sdk) when creating the agent.

To try the whole conversation in one file, use Node.js 20+ and save the
following as `first.mjs`. Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`
on the server. Pick a [Chat Completions model](providers/chat-completions.md)
with forced function selection and `parallel_tool_calls` support.
Run `node first.mjs`. **This makes paid requests**, including review calls.

```js
import { createAgent, tool } from '@agent-inside/core';
import { openAICompatible } from '@agent-inside/core/provider';
import { z } from 'zod';

const key = process.env.OPENROUTER_API_KEY;
const id = process.env.OPENROUTER_MODEL;
if (!key || !id) throw new Error('Set OPENROUTER_API_KEY and OPENROUTER_MODEL');
const model = openAICompatible({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: key,
  model: id,
});

const venue = {
  findTables(guests = 2) {
    if (guests > 6) return [];
    return guests <= 4 ? ['7 pm', '8 pm'] : ['8 pm'];
  },
};

const tools = {
  tables: tool({
    kind: 'read',
    description:
      'Find tables tonight',
    inputSchema: z.object({
      guests: z.int().min(1),
    }),
    execute: ({ guests }) =>
      venue.findTables(guests),
  }),
};

const chat = createAgent({
  model, tools,
}).startThread();

const first = await chat.run(
  'A table for four tonight?'
);
// first.text → "7 or 8 pm."

const next =
  await chat.run('For six?');
// next.text → "Only 8 pm."

for (const turn of [first, next]) {
  if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);
  console.log(turn.text);
}
```

The first answer should offer 7 and 8 pm. The second should offer only 8 pm.
Wording can vary. Change `guests <= 4` to `guests <= 6` and repeat the
conversation. Both parties should now have the same choice.

For real availability, [supply the authorized service](http.md#pass-private-context-to-a-read)
on each request. A lookup never holds a table. To let people book one,
[add an action](conversations.md#actions-and-existing-tools).

## Choose your packages

Keep Auth, MCP, NestJS and OpenTelemetry on the same exact version as Core.
Upgrading from 0.1.0? Follow the [upgrade order](tool-migration.md#upgrade-order-from-010)
before switching servers. Core alone supports direct providers. Add a
schema library when your own tools use one.

| Entry point | Agent Inside packages | Additional dependencies |
| --- | --- | --- |
| [Chat Completions](providers/chat-completions.md) or a custom provider | [Core](../sdk/typescript/core/) | None |
| Workers AI | Core | `zod@^4.5.4` |
| Chat with AI SDK models | Core | `ai@^6.0.191 zod@^4.5.4` |
| MCP over HTTP | Core, [MCP](../sdk/typescript/mcp/) | `zod@^4.5.4` |
| Chat and MCP | Core, MCP | `zod@^4.5.4`, plus `ai@^6.0.191` for SDK models |
| Shared permissions with your own login | Core, MCP | `zod@^4.5.4` and [your existing login](#reuse-an-existing-login-and-permissions) |
| Built-in personal tokens or OAuth integration | Add [Auth](../sdk/typescript/auth/) | See the [auth guide](../sdk/typescript/auth/) |
| NestJS injection | Core, [NestJS](../sdk/typescript/nestjs/) | `@nestjs/common@^12.0.0`, plus peers for your provider |
| OpenTelemetry | Core, [OTel](../sdk/typescript/otel/) | `@opentelemetry/api@^1.10.0` |

Check [provider dependencies](providers/README.md)
when selecting a model connection. See the [public API boundary](README.md#public-api-boundary)
before choosing a lower-level entry point.

Already using the AI SDK? [Start with one model](providers/README.md#ai-sdk)
for routing, generation and review. For a server with signed-in users,
[bind each conversation to its owner](http.md#share-one-agent) before
accepting thread IDs from clients.

## Choose a provider

Import `createAgent` from `@agent-inside/core` for Workers AI and custom transports.
For AI SDK models, including OpenRouter and Vercel, import `createAgent` from
`@agent-inside/core/ai-sdk`.
All connections use the same tools and thread methods. The first three include Jev for classification and
review, plus three model tiers. Follow one guide for credentials and setup.

| Connection                                      | Provider                                            |
| ----------------------------------------------- | --------------------------------------------------- |
| [OpenRouter](providers/openrouter.md)            | `openRouter(key)`                                   |
| [Vercel AI Gateway](providers/vercel.md)         | `vercelGateway(key)`                                |
| [Cloudflare Workers AI](providers/cloudflare.md) | `workersProvider(env.AI, env.GATEWAY_ID)`           |
| [Your AI SDK models](providers/README.md#ai-sdk)  | `aiSdk(model)` or `{ models, jev }` |

For portable tools, declare a `ToolKind`. To connect a model or
omit the AI SDK dependency, see [provider capabilities](providers/README.md).

## One stock lookup, two ways to use it

Run `npm run example:shared` after [setting up the examples](../README.md#try-it-offline). The [authenticated example](../examples/typescript/shared.mjs)
registers the same [inventory tools](../examples/typescript/support/staff-tools.mjs) for chat
and MCP. A signed-in user and a read-only token both get the same count.

In your app, derive the chat principal from your login session and forward
the original bearer token to `mcp.handle(request)`. [Configure Auth](../sdk/typescript/auth/README.md#define-your-policy)
with your HTTPS endpoint and durable token store. Both paths check current
permissions. A token can only narrow access.

### Reuse an existing login and permissions

You can share protected tools across chat and MCP without installing
`@agent-inside/auth`. Declare your own permission names with `definePermissions`.
For example, a notes app can use `notes.read` and keep its existing user IDs.
Implement Core's `AgentAuth` with your session and permission lookup. For MCP,
create the server without `auth`, authenticate each request in your middleware
and pass the same lookup result to `mcp.handle(request, { context, permissions })`.
Keep document ownership checks in the service. The [MCP guide](../sdk/typescript/mcp/README.md#connect-a-route)
also shows how to grant access by tool name.

## Run the repository examples in another project

For an offline chat in another project, install Core, the AI SDK and Zod. Copy `examples/typescript/example.mjs` and `examples/typescript/support/`
from this checkout, preserving the paths. Run `node examples/typescript/example.mjs red`
and expect `red: 12 bottles`. With the same dependencies, copy and run
[`history.mjs`](../examples/typescript/history.mjs) or [`approval.mjs`](../examples/typescript/approval.mjs)
under `examples/typescript/`. For approval and the [restart walkthrough](conversations.md#persist-a-conversation),
also copy `examples/typescript/file-threads.mjs`.

To run the authenticated example in another project, copy `examples/typescript/shared.mjs`
and `examples/typescript/support/` into the same paths there. The MCP client is a demo dependency.

```sh
npm install @agent-inside/core @agent-inside/mcp @agent-inside/auth \
  'ai@^6.0.191' 'zod@^4.5.4' @modelcontextprotocol/client@2.5.0
node examples/typescript/shared.mjs shortage
```

Copy `examples/typescript/playground.mjs` as well for `node examples/typescript/playground.mjs --shared shortage`.
