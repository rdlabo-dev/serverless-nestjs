# Agent Inside

**Define tools once for your in-app AI assistant and MCP server.**

Agent Inside is an SDK for turning existing app functions into AI tools.
Your in-app assistant and MCP server share the same input checks and
permission rules. You choose what each caller can do.

For example, an external assistant can show how much a change would cost.
Users request, review and confirm the change in your app.

**[Try shared permissions and approval without an API key](#try-it-offline)**

| TypeScript feature | [AI SDK 6](https://vercel.com/blog/ai-sdk-6) | [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Agent Inside |
| --- | :---: | :---: | :---: |
| Validate tool inputs | ✓ | ✓ | ✓ |
| Run a model-driven tool loop | ✓ | — | ✓ |
| Manage chat state with React hooks | ✓ | — | — |
| Stream answer text as the model generates it | ✓ | — | — |
| Serve tools over MCP | — | ✓ | ✓ |
| Connect to an external MCP server | ✓ | ✓ | — |
| Run multiple local writes in parallel in one model step | ✓ | — | — |
| Require human approval in chat | ✓ | — | ✓ |
| Have a model review tool calls before execution in chat | — | — | ✓ |
| [Share tool permissions across chat and MCP](docs/architecture.md#sharing-a-booking-action) | — | — | ✓ |
| [Ask for approval again if the preview changes](docs/typescript/confirmation.md) | — | — | ✓ |

**Design choices**

- Keep your [existing UI](docs/typescript/screen.md) and choose which tools to register. Bring your own MCP client to connect to other servers.
- Show [live progress](docs/typescript/api.md#streaming) while the agent reviews the answer. A rejected draft stays out of the conversation.
- Run [independent reads](docs/typescript/execution.md#parallel-reads) in parallel. The agent won’t batch writes in one step because they can affect the same record.

## First conversation

Suppose your restaurant app calls `venue.findTables(guests)` to show
available tables. Use the same lookup in both places, with `venue` scoped
to the restaurant the caller can access.

```js
import { createAgent, tool } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

const tools = {
  tables: tool({
    kind: 'read',
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int().min(1) }),
    execute: ({ guests }) => venue.findTables(guests),
  }),
};

const agent = createAgent({ model, tools });
const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
```

```sh
npm install @agent-inside/core @agent-inside/mcp 'zod@^4.5.4'
```

- **[Chat only](docs/typescript/README.md#ask-about-a-table)** — Skip the MCP package. Ask “A table for four tonight?” and then “For six?” in the same thread. The agent uses your model for generation and review.
- **[MCP only](sdk/typescript/mcp/README.md#connect-a-route)** — Skip `createAgent`. Authenticate each request and grant access to `tables` for the caller’s restaurant. The external assistant supplies the model.
- **[Python](#python)** — Use your function’s type hints for in-app chat.

## What if I change my reservation?

A guest has a booking for two at ¥11,500. They want to compare prices
before deciding whether to change the party size.

Define [one action](docs/typescript/tools.md#ask-what-would-change) with
`preview` to calculate the price and `execute` to save the change.
Pass this catalog as `tools` to both `createAgent` and `createMcpServer`.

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

Agent Inside exposes `preview_update` as a regular read-only MCP tool.
The external assistant can quote a price with `booking.view`. To change the
booking, the guest starts a separate request in the app.

| Guest request | What happens with approval required |
| --- | --- |
| “What would four cost?” | The external assistant quotes ¥19,500. The booking stays at two. |
| “Change my booking to three.” | In the app, a guest with both grants sees two → three guests and ¥11,500 → ¥15,500. |
| Confirm | The agent rechecks the preview. A changed price needs fresh approval. Your service commits the approved version. |

## Try it offline

The external assistant can quote a price for four. Only the guest in the app
can confirm a change to three. Try it with Node.js 22.19+ and npm.
The [example](examples/typescript/approval.mjs) uses a scripted model and temporary SQLite database.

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
[Compare model calls and costs](eval/README.md#compare-with-ai-sdk) before setting a budget.

Already using AI SDK? [Keep your model connection](docs/typescript/providers/README.md#ai-sdk)
and [redefine local tools](docs/typescript/tool-migration.md#replace-the-old-apis) with Agent Inside’s `tool()`.
Upgrading from 0.1.0? [Upgrade clients and drain pending writes](docs/typescript/tool-migration.md)
before switching servers.

Agent Inside follows the official MCP specifications for
[tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
and [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
We also adopt ideas from [Specification Enhancement Proposals](https://modelcontextprotocol.io/community/sep-guidelines)
before they’re final when they improve the user experience and work with existing clients.

[Developer guide](docs/README.md) · [API reference](docs/typescript/api.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
