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

To prevent duplicate writes on retry, your service must enforce a unique
operation ID and save the receipt in the same transaction as the booking change.

## Try it offline

Run one lookup through in-app chat and an MCP client. Both should report
the same result. The examples use scripted responses and need no API key.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
```

**TypeScript** · Node.js 22.19+ and npm

```sh
npm ci
npm run example:shared
```

Both print `red: 12 bottles`.

**Python** · Standard CPython 3.14+, stable Rust and a system linker on Linux or macOS

In a fresh virtual environment, build from this checkout. PyPI 0.2.0 lacks MCP.

```sh
python -m pip install './sdk/python[chat,mcp]'
python -I examples/python/shared.py
```

Both print `7 pm or 8 pm`.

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

[Complete TypeScript example](docs/typescript/README.md)

### Python

If you ran the offline example, keep that environment and skip installation.
For chat alone, install the PyPI release in a fresh environment using
CPython 3.12 on Linux x86_64 or macOS arm64.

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

**Python** · Use the source build with the `mcp` extra on CPython 3.14+.
Use the `tables` function above for a single venue behind authentication middleware.

```python
from agent_inside.mcp import create_mcp_server

app = create_mcp_server(
    "restaurant", allowed_hosts=["booking.example.com"],
    tools=lambda request: [tables] if request.state.user.can_view(venue) else [],
)
```

## Why Agent Inside?

| Built-in TypeScript features | [AI SDK 6](https://vercel.com/blog/ai-sdk-6) | [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Agent Inside |
| --- | :---: | :---: | :---: |
| Agent execution loop | ✅ |  | ✅ |
| Stream answer text as it’s generated | ✅ |  |  |
| MCP client | ✅ | ✅ |  |
| MCP server |  | ✅ | ✅ |
| Human approval in chat | ✅ |  | ✅ |
| Model review before tool execution in chat |  |  | ✅ |
| Shared tools and permissions for chat and MCP servers |  |  | ✅ |
| Separate preview and execution permissions |  |  | ✅ |
| Fresh approval when a preview changes |  |  | ✅ |

In an authenticated TypeScript route, `return agent.runStreamed(request).toResponse()`
streams progress over SSE. The answer arrives after review.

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
