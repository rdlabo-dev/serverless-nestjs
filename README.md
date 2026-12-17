# Agent Inside

**Define tools once for your in-app AI assistant and MCP server.**

Your app already has business logic and permissions. Adding AI shouldn't
mean defining them twice.

Build in-app chat with TypeScript or Python. Both SDKs can serve the same
reads over MCP. Python 0.2.0 supports chat only.

## From questions to actions

A guest has a booking for two. Their external assistant has read-only access.
The guest requests and confirms changes in the app.

| Guest request | What happens |
| --- | --- |
| “What’s my current total?” | The booking service reports ¥11,500 for two. |
| “What would four cost?” | The external assistant quotes ¥19,500. The booking stays at two. |
| “Put three on the form.” | The app drafts a change to three guests. Nothing is saved. |
| “Change my booking to three.” | The app shows the change for approval. Two guests → three, ¥11,500 → ¥15,500. |
| Confirm | The agent rechecks the preview. If the terms changed, the app asks again. Otherwise the booking service checks the version and saves the change. |

To prevent duplicate writes on retry, have your service [enforce a unique operation ID and store the receipt with the update](docs/typescript/examples.md#take-the-booking-example-to-production) in the same transaction.

[TypeScript previews](docs/typescript/tools.md#ask-what-would-change) · [TypeScript forms](docs/typescript/screen.md) · [Python approvals](docs/python/confirmation.md)

## Try it offline

Both examples use scripted responses and a temporary SQLite database. No API key is required.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
```

**TypeScript** · Node.js 22.19+ and npm

```sh
npm ci
node examples/typescript/approval.mjs
```

The [approval example](examples/typescript/approval.mjs) blocks a write from a view-only token.
It prints `Approval retried. One change saved for three guests.`

**Python** · CPython 3.12 on Linux x86_64 or macOS arm64

```sh
python -m pip install --only-binary=agent-inside 'agent-inside==0.2.0'
python -I examples/python/recovery.py
```

The [recovery example](examples/python/recovery.py) verifies that a lost response
didn’t cause a second reservation. It prints `Reserved red.`

## Share your first tool

Use the availability lookup behind your booking screen. Pass in your
`model` and a `venue` the caller can access. Live model calls may incur charges.

### TypeScript

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

```js
import { createAgent, tool } from '@agent-inside/core';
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
const result = await agent.run('A table for four tonight?');
if (result.finishReason !== 'completed') throw new Error(result.finishReason);
console.log(result.text);
```

In an authenticated HTTP route, [stream progress and the reviewed reply](docs/typescript/api.md#streaming)
with `return agent.runStreamed(request).toResponse()`.

[Complete TypeScript example](docs/typescript/README.md)

### Python

Use CPython 3.12 on Linux x86_64 or macOS arm64 for the PyPI release.

```sh
python -m pip install --only-binary=agent-inside 'agent-inside[chat]==0.2.0'
```

```python
import asyncio
from agent_inside import Agent

def tables(guests: int) -> list[str]:
    """Find tables tonight"""
    if guests < 1:
        raise ValueError("Expected at least one guest")
    return venue.find_tables(guests)

agent = Agent(model=model, tools=[tables])
result = asyncio.run(agent.run("A table for four tonight?"))
if result.finish_reason != "completed":
    raise RuntimeError(result.finish_reason)
print(result.text)
```

[Complete Python example](docs/python/README.md)

### Serve the same tool over MCP

The external assistant supplies the model. Use the same lookup and authorize
each request for the caller’s restaurant.

**TypeScript**

```sh
npm install @agent-inside/mcp
```

```js
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
```

[Connect an authenticated route](docs/typescript/mcp.md)

**Python** · Use the source build with the `mcp` extra on CPython 3.14+.
Use the `tables` function above for a single venue behind authentication middleware.

```python
from agent_inside.mcp import create_mcp_server

app = create_mcp_server(
    "restaurant", allowed_hosts=["booking.example.com"],
    tools=lambda request: [tables] if request.state.user.can_view(venue) else [],
)
```

[Share permissions across chat and MCP](docs/python/mcp.md)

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

## Documentation

| Topic | TypeScript | Python |
| --- | --- | --- |
| Getting started | [Install and run](docs/typescript/README.md) | [Install and run](docs/python/README.md) |
| Tools | [Define tools](docs/typescript/tools.md) | [Define tools](docs/python/tools.md) |
| Model providers | [Choose a connection](docs/typescript/providers/README.md) | [Choose a connection](docs/python/providers/README.md) |
| MCP server | [Share tools](docs/typescript/mcp.md) | [Share tools](docs/python/mcp.md) |
| Conversations | [Continue a conversation](docs/typescript/conversations.md) | [Continue a conversation](docs/python/conversations.md) |
| Approval and recovery | [Pause and resume an action](docs/typescript/confirmation.md) | [Pause and resume an action](docs/python/confirmation.md) |
| Examples | [Run locally](docs/typescript/examples.md) | [Run locally](docs/python/examples.md) |
| API reference | [Agent API](docs/typescript/api.md) | [Agent API](docs/python/api.md) |

---

[How a turn works](docs/architecture.md) · [Shared tool contract](docs/tool-contract.md) · [SDK differences](docs/sdk-differences.md)<br>
[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
