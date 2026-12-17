# Agent Inside

**Define tools once for your in-app AI assistant and MCP server.**

Your app already has business logic and permissions. Adding AI shouldn't
mean defining them twice.

Build in-app chat with [TypeScript](#typescript) or [Python](#python).
The TypeScript SDK also serves your tools over MCP.

[Why Agent Inside?](#why-agent-inside) · [Try it without an API key](#try-it-offline)

## Share your first tool

Answer “A table for four tonight?” with the lookup behind your booking
screen. Both examples use your `model` and a `venue` the caller can access.

### TypeScript

For chat alone, skip `@agent-inside/mcp` and both `createMcpServer` lines.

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

Use CPython 3.12 on Linux x86_64 or macOS arm64 for the [PyPI release](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md#choose-an-installation).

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
| [Stream answer text as it’s generated](docs/typescript/api.md#streaming) | ✅ |  |  |
| MCP client | ✅ | ✅ |  |
| MCP server |  | ✅ | ✅ |
| Human approval in chat | ✅ |  | ✅ |
| [Model review before tool execution in chat](docs/architecture.md#the-turn-loop) |  |  | ✅ |
| [Shared tools and permissions for chat and MCP servers](examples/typescript/shared.mjs) |  |  | ✅ |
| [Separate preview and execution permissions](examples/typescript/approval.mjs) |  |  | ✅ |
| [Fresh approval when a preview changes](docs/typescript/confirmation.md) |  |  | ✅ |

Agent Inside follows the MCP specifications for [tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
and [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
We adopt ideas from [proposals](https://modelcontextprotocol.io/community/sep-guidelines)
early when they improve the experience and work with existing clients.

## From questions to actions

A guest has a booking for two. An external assistant can check prices.
The guest requests and confirms changes in the app.

| Guest request | What happens |
| --- | --- |
| “What’s my current total?” | The booking service reports ¥11,500 for two. |
| “What would four cost?” | The external assistant quotes ¥19,500. The booking stays at two. |
| “Put three on the form.” | The app drafts a change to three guests. Nothing is saved. |
| “Change my booking to three.” | The app shows the change for approval. Two guests → three, ¥11,500 → ¥15,500. |
| Confirm with the same quote | The agent rechecks the preview. The booking service saves the approved change once. |
| Confirm after a price change | The app shows the new total and asks again. The booking stays at two until the guest approves. |

[TypeScript previews](docs/typescript/tools.md#ask-what-would-change) · [TypeScript forms](docs/typescript/screen.md) · [Python approvals](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md#versioned-writes)

## Try it offline

Both examples use scripted responses and a temporary SQLite database.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
```

**[TypeScript](examples/typescript/approval.mjs)** · Node.js 22.19+ and npm

```sh
npm ci
node examples/typescript/approval.mjs
```

The external assistant can quote a price but cannot change the booking.
The app reports `Approval retried. One change saved for three guests.`

**[Python](examples/python/recovery.py)** · [Install the Python package](#python) first.

```sh
python -I examples/python/recovery.py
```

The app recovers a reservation after a lost response. It prints `Reserved red.` and verifies that only one reservation exists.

## Documentation

- **TypeScript** · [Guide](docs/typescript/README.md) · [API](docs/typescript/api.md) · [MCP](sdk/typescript/mcp/README.md) · [AI SDK models](docs/typescript/providers/README.md#ai-sdk) · [Migration](docs/typescript/tool-migration.md)
- **Python** · [Released SDK](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md) · [Development version](docs/python/README.md) · [Language differences](docs/python/README.md#moving-between-typescript-and-python)
- **Architecture** · [How a turn works](docs/architecture.md) · [Shared tool contract](docs/tool-contract.md)
- **Production** · [TypeScript deployment checks](docs/typescript/examples.md#take-the-booking-example-to-production) · [Python write recovery](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md#versioned-writes) · [Compare TypeScript model calls and costs](eval/README.md#compare-with-ai-sdk)

[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
