# Agent Inside

**Define tools once for your in-app AI assistant and MCP server.**

Your app already has business logic and permissions. Adding AI shouldn't
mean defining them twice.

[TypeScript](#typescript) · [Python](#python) · [Try it without an API key](#try-it-offline)

## Share your first tool

Use your booking screen’s availability lookup to answer “A table for four
tonight?” Supply your `model` and a `venue` the caller can access.
Both SDKs support in-app chat. TypeScript also includes an MCP server.

### TypeScript

```sh
npm install @agent-inside/core @agent-inside/mcp 'zod@^4.5.4'
```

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

[Run the lookup in chat](docs/typescript/README.md#ask-about-a-table) · [Connect an MCP route](sdk/typescript/mcp/README.md#connect-a-route)

### Python

Install the PyPI release with CPython 3.12 on Linux x86_64 or macOS arm64.

```sh
python -m pip install --only-binary=agent-inside 'agent-inside[chat]==0.2.0'
```

```python
from agent_inside import Agent

def tables(guests: int) -> list[str]:
    """Find tables for tonight."""
    return venue.find_tables(guests)

agent = Agent(model=model, tools=[tables])
```

[Run the lookup in chat](docs/python/README.md#ask-about-a-table) · [Build from source for CPython 3.14+](docs/python/README.md#install-from-source)

## Why Agent Inside?

| Built-in TypeScript features | [AI SDK 6](https://vercel.com/blog/ai-sdk-6) | [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Agent Inside |
| --- | :---: | :---: | :---: |
| Agent execution loop | ✅ |  | ✅ |
| MCP server |  | ✅ | ✅ |
| [One local tool catalog for chat and MCP serving](examples/typescript/shared.mjs) |  |  | ✅ |
| [Separate permissions for preview and execution](examples/typescript/approval.mjs) |  |  | ✅ |
| MCP client | ✅ | ✅ |  |
| [Stream answer text as it’s generated](docs/typescript/api.md#streaming) | ✅ |  |  |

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

Both examples use scripted model responses and a temporary SQLite database.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
```

- **[TypeScript](examples/typescript/approval.mjs)** · With Node.js 22.19+, run `npm ci` and then `node examples/typescript/approval.mjs`. A view-only MCP token can get a quote. Retrying the in-app approval saves one change.
- **[Python](examples/python/recovery.py)** · With the [Python package installed](#python), run `python -I examples/python/recovery.py`. The app recovers a reservation after a lost response without repeating the write.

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
