# Agent Inside

**Define tools once for your in-app AI assistant and MCP server.**

Agent Inside is an SDK for turning existing app functions into AI tools.
It runs the conversation in your app. Over MCP, the external assistant
runs the conversation.

You define the inputs and permissions once. Each caller gets only the
access you grant, so an external assistant can preview a change while
the user confirms it in your app.

| TypeScript feature | [AI SDK 6](https://vercel.com/blog/ai-sdk-6) | [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Agent Inside |
| --- | :---: | :---: | :---: |
| Validate tool inputs | ✓ | ✓ | ✓ |
| Run a model-driven tool loop | ✓ | — | ✓ |
| Serve tools over MCP | — | ✓ | ✓ |
| Connect to an external MCP server | ✓ | ✓ | — |
| Require human approval in chat | ✓ | — | ✓ |
| Have a model review tool calls before execution in chat | — | — | ✓ |
| [Share tool permissions across chat and MCP](docs/architecture.md#sharing-a-booking-action) | — | — | ✓ |
| [Ask for approval again if the preview changes](docs/typescript/confirmation.md) | — | — | ✓ |

You can [keep your AI SDK model](docs/typescript/providers/README.md#ai-sdk).
[Redefine local tools](docs/typescript/tool-migration.md#replace-the-old-apis) with Agent Inside’s `tool()`.

[Try the booking offline](#try-it-offline) · [Connect MCP only](sdk/typescript/mcp/README.md#connect-a-route) · [Python](#python)

## First conversation

Suppose your restaurant app already calls `venue.findTables(guests)` to
show available tables. Use the same lookup in chat, with `venue` scoped
to the signed-in guest.
Import `createAgent` and `tool` from `@agent-inside/core` and `z` from `zod`.

```js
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

The thread carries the first question into “For six?” Agent Inside checks
the proposed arguments and calls your lookup. Your service decides what's available.

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

[Run the complete example](docs/typescript/README.md#ask-about-a-table) with a model.
Start a separate thread for each conversation. Generation and review both
use model calls. [Compare the cost and results](eval/README.md#compare-with-ai-sdk).

## Use the same tool over MCP

Agent Inside follows the official MCP specifications for
[tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
and [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
We also adopt ideas from [Specification Enhancement Proposals](https://modelcontextprotocol.io/community/sep-guidelines)
before they’re final when they improve the user experience and work with existing clients.

Install `@agent-inside/mcp` and pass the same `tools` to the server.
The external client supplies its own model.

```js
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
```

[Authenticate each request](sdk/typescript/mcp/README.md#connect-a-route)
and grant access to `tables` only for the caller's restaurant.

## What if I change my reservation?

A guest has a booking for two at ¥11,500. They want to compare prices
before deciding whether to change the party size.

Define [one action](docs/typescript/tools.md#ask-what-would-change) with
`preview` to calculate the price and `execute` to save the change.
Share the following catalog as `tools` in chat and MCP.

```js
import { createToolCatalog } from '@agent-inside/core/tools';

const bookingTools = createToolCatalog({
  update: {
    tool: updateBooking,
    permissions: ['booking.change'],
    preview: { permissions: ['booking.view'] },
  },
});
```

| Guest request | What happens with approval required |
| --- | --- |
| “What would four cost?” | With only `booking.view`, the external assistant calls `preview_update` and quotes ¥19,500. The booking stays at two. |
| “Change my booking to three.” | In the app, a guest with both grants sees two → three guests and ¥11,500 → ¥15,500. |
| Confirm | The agent rechecks the preview. A changed price needs fresh approval. Your service commits the approved version. |

## Try it offline

Use Node.js 22.19+ and npm. The [booking example](examples/typescript/approval.mjs)
uses a scripted model, an MCP client and a temporary SQLite database.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
node examples/typescript/approval.mjs
```

The example checks that a view-only token cannot change the booking over MCP.
It reopens SQLite and reloads the confirmation in a fresh agent for each attempt.
The last line should read `Approval retried. One change saved for three guests.`

## Python

The Python SDK uses your function's type hints and docstring as its tool definition.

```python
from agent_inside import Agent

def tables(guests: int) -> list[str]:
    """Find tables for tonight."""
    return venue.find_tables(guests)

agent = Agent(model=model, tools=[tables])
```

[Run a lookup in Python](docs/python/README.md) on CPython 3.12 for Linux x86_64
or macOS arm64. The MCP server is part of the TypeScript SDK.

## Build your integration

Keep your login, UI and server. [Check what your app must provide](docs/typescript/examples.md#take-the-booking-example-to-production).
Upgrading from 0.1.0? [Upgrade clients and drain pending writes](docs/typescript/tool-migration.md)
before switching servers.

[Developer guide](docs/README.md) · [API reference](docs/typescript/api.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
