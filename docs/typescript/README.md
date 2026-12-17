# Use Agent Inside in your Node.js app

Ask for a table for four, then change the party size without repeating the question.

## Ask about a table

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

If you have a [model connection](providers/README.md), keep it and replace
the sample `venue` with your own service. For an AI SDK model, use
[the AI SDK adapter](providers/README.md#ai-sdk) when creating the agent.

To try the whole conversation in one file, use Node.js 22.19+ and save the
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
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int().min(1) }),
    execute: ({ guests }) => venue.findTables(guests),
  }),
};

const chat = createAgent({ model, tools }).startThread();
for (const question of ['A table for four tonight?', 'For six?']) {
  const turn = await chat.run(question);
  if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);
  console.log(turn.text); // “7 or 8 pm” then “Only 8 pm”
}
```

The first answer should offer 7 and 8 pm. The second should offer only 8 pm.
Wording can vary. Change `guests <= 4` to `guests <= 6` and repeat the
conversation. Both parties should now have the same choice.

## Use it in your app

Replace the sample venue with [the caller’s authorized service](http.md#pass-private-context-to-a-read)
and [keep the thread private](conversations.md). A lookup never holds a table.
For an external assistant, [connect the same tools to MCP](../../sdk/typescript/mcp/README.md#connect-a-route).
See the [API reference](api.md) for individual options.

| Guest request | Next step |
| --- | --- |
| “What would four cost?” | [Expose a read-only preview](tools.md#ask-what-would-change) |
| “Put four on the form.” | [Propose a draft](screen.md) |
| “Change it to four.” | [Pause for approval](confirmation.md) |

[Try a booking change offline](examples.md) and [check the production requirements](examples.md#take-the-booking-example-to-production).
For chat, [compare model calls and latency](../../eval/README.md#compare-with-ai-sdk)
before you [set a budget](usage.md).

## Choose your packages

Keep Auth, MCP, NestJS and OpenTelemetry on the same exact version as Core.
Upgrading from 0.1.0? Follow the [upgrade order](tool-migration.md#upgrade-order-from-010)
before switching servers. Core alone supports direct providers. Add a
schema library when your own tools use one.

| Entry point | Agent Inside packages | Additional dependencies |
| --- | --- | --- |
| [Chat Completions](providers/chat-completions.md) or a custom provider | [Core](../../sdk/typescript/core/) | None |
| Workers AI | Core | `zod@^4.5.4` |
| Chat with AI SDK models | Core | `ai@^6.0.191 zod@^4.5.4` |
| MCP over HTTP | Core, [MCP](../../sdk/typescript/mcp/) | `zod@^4.5.4` |
| Chat and MCP | Core, MCP | `zod@^4.5.4`, plus `ai@^6.0.191` for SDK models |
| Shared permissions with your own login | Core, MCP | `zod@^4.5.4` and [your existing login](#reuse-an-existing-login-and-permissions) |
| Built-in personal tokens or OAuth integration | Add [Auth](../../sdk/typescript/auth/) | See the [auth guide](../../sdk/typescript/auth/) |
| NestJS injection | Core, [NestJS](../../sdk/typescript/nestjs/) | `@nestjs/common@^12.0.0`, plus peers for your provider |
| OpenTelemetry | Core, [OTel](../../sdk/typescript/otel/) | `@opentelemetry/api@^1.10.0` |

For other model connections, see [provider setup](providers/README.md).
Check [peer dependencies](api.md#compatibility-before-10) for lower-level imports.

## Reuse an existing login and permissions

You can share protected tools across chat and MCP without installing
`@agent-inside/auth`. Declare your own permission names with `definePermissions`.
For example, a notes app can use `notes.read` and keep its existing user IDs.
Implement Core's `AgentAuth` with your session and permission lookup. For MCP,
create the server without `auth`, authenticate each request in your middleware
and pass the same lookup result to `mcp.handle(request, { context, permissions })`.
Keep document ownership checks in the service. The [MCP guide](../../sdk/typescript/mcp/README.md#connect-a-route)
also shows how to grant access by tool name.
