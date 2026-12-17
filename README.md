# Agent Inside

**You define the tools. Agent Inside runs the conversation.**

Your booking screen already calls `venue.findTables(guests)`.
Give that same function to your AI assistant.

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

const first = await chat.run('A table for four tonight?'); // 7 or 8 pm
const next = await chat.run('For six?');                   // Only 8 pm
```

You never wrote a rule for “For six?” The thread keeps the question in
context. Agent Inside checks the proposed arguments, calls your function
and gives the result back to the model. Your restaurant decides what's available.

## First conversation

### JavaScript and TypeScript

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

Import `createAgent` and `tool` from `@agent-inside/core` and `z` from `zod`.
Use your [model connection](docs/typescript/providers/README.md) and the service for
the restaurant the caller can access. Start a separate thread for each conversation.

[Run the complete example](docs/typescript/README.md#ask-about-a-table) with a live
model, then change the available times to see the answers follow your data.

## Use the same tool over MCP

Want the same lookup in an external assistant? Pass the same `tools` object
to the MCP server after installing `@agent-inside/mcp`.

```js
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({
  name: 'restaurant',
  version: '1.0.0',
  tools,
});
```

[Connect it to an authenticated route](sdk/typescript/mcp/README.md#connect-a-route).
An MCP client runs its own conversation. You can use the server on its own
without configuring a model.

## What if I change my reservation?

**“How much would four people cost?”** and **“Change my booking to four”**
can use one action. Your service calculates the new price in `preview`
and saves the change in `execute`. Give the preview its own read permission
when people should be able to explore a change.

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

With [approval required](docs/typescript/confirmation.md), the same person can compare
options before deciding.

| They ask | What happens |
| --- | --- |
| “What would four cost?” | `preview_update` returns ¥19,500. The booking stays at two. |
| “And three?” | The new quote is ¥15,500. Still no write. |
| “Change it to three.” | Your app shows the change from two to three and ¥11,500 to ¥15,500. |
| They tap **Confirm** | Your app resumes the saved request. The service checks the approved version and commits once. |

[Expose a preview](docs/typescript/tools.md#ask-what-would-change) only when its contents
are safe to share. Your app owns the confirmation screen, authorization and
atomic write.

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

## Try it offline

To test permissions and approval without paying for model calls, run the
[examples](docs/typescript/examples.md) with Node.js 22.19+ and npm. They use scripted
model responses and real local tools.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
node examples/typescript/shared.mjs
node examples/typescript/approval.mjs
```

The inventory lookup prints the same count in chat and MCP. The reservation
example prints `Bookings saved: 0` after the preview and `Bookings saved: 1`
after a simulated confirmation click.

## What we didn't build

Keep your login, your UI and your existing server. Use the function behind
a button as a tool, [limit access per user](docs/typescript/http.md#per-user-tool-permissions)
and [show a draft in your own form](docs/typescript/screen.md). You can run the agent
inside your [HTTP handler](docs/typescript/http.md#serve-an-existing-agent).

## Build your integration

The [developer guide](docs/README.md) covers serving users, protecting data
and recovering interrupted work. Upgrading from 0.1.0? [Upgrade clients
and drain pending writes](docs/typescript/tool-migration.md) before switching servers.

[API reference](docs/typescript/api.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
