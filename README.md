# Agent Inside

**Define your tools once. Agent Inside runs the agent loop in your app.**

Your app owns the business logic and permissions. In TypeScript and Python,
Agent Inside reviews proposed tool calls and answers, feeds results back to
the model, and pauses for human approval when required. You can also serve
the same reads over MCP.

[Try the Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/) with TypeScript or Python. No API key required.

## How the harness works

“What would four cost?” and “Change my booking to four” can use the same
tool. The first request needs a quote. The second needs the guest's approval
before the booking changes.

In chat, the model proposes a step and the reviewer checks it. The
[shared Rust runtime](runtime/BOUNDARIES.md) decides whether to execute,
retry, pause or stop. Your app controls access and performs the actual work.

```mermaid
flowchart TD
    Request[Request and history] --> Context[Select context and enabled tools]
    Context --> Model[Model proposes a step]
    Model -->|Tool call| Call[Validate inputs and review intent]
    Model -->|Draft answer| Answer[Review claims against results]
    Call -->|Rejected| Model
    Answer -->|Revise| Model
    Answer -->|Accepted| Reply[Reply to the guest]
    Call -->|Read or preview| Read[App looks up the booking or quote]
    Read -->|New evidence| Model
    Call -->|Approval required| Preview[Show the proposed change]
    Preview -->|Guest confirms| Check{Same terms?}
    Check -->|No| Preview
    Check -->|Yes| Save[App saves the change and issues a receipt]
```

- **Routing.** When the TypeScript provider offers multiple model tiers,
  the harness can classify the request to choose one. With a single model
  and no read to select, automatic routing skips that call.
- **Tool review.** Input and output schemas help the reviewer see why
  fetching a booking ID is useful for a quote. Looking up the staff roster
  could pass the same access checks and still be irrelevant.
- **Execution.** Independent reads can run in parallel. A quote that needs
  the booking ID waits for the lookup. Retries consume the turn's remaining
  steps and token budget.
- **Approval and recovery.** If the price changes, the guest decides again.
  If the service saves the booking but the response is lost, the harness
  can use the app's receipt to recover the outcome without writing twice.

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

One action with a preview can quote a change in chat and request approval
when the guest wants to proceed. See the booking example in
[TypeScript](docs/typescript/tools.md#ask-what-would-change) or [Python](docs/python/tools.md#preview-a-change).

To prevent duplicate writes on retry, your service must enforce a unique
operation ID and save the receipt in the same transaction as the booking change.

## Share your first tool

Use your own `model` and a `venue` the caller can access. Live model calls may incur charges.

### TypeScript

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

```js
import { ToolKind, createAgent, tool } from '@agent-inside/core';
import { z } from 'zod';

const tools = {
  tables: tool({
    kind: ToolKind.Read,
    enabled: true,
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int().min(1) }),
    outputSchema: z.array(z.string()),
    execute: ({ guests }) => venue.findTables(guests),
  }),
};

const agent = createAgent({ model, tools });
const result = await agent.run('A table for four tonight?');
if (result.finishReason !== 'completed') throw new Error(result.finishReason);
console.log(result.text);
```

### Python

Use CPython 3.12+ on Linux (x86_64, arm64), macOS arm64 or Windows x86_64.

If you plan to serve this tool over MCP too, install both extras in one step
and skip the individual installs below.

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[chat,mcp]'
```

For chat alone:

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[chat]'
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

Try “And tomorrow?” with the same tool. It only covers tonight. A useful
answer explains that tomorrow’s availability is unknown. “No tables left”
would require a lookup for tomorrow. A completed turn can be a question or
an explanation, and a booking still needs a receipt from your service.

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

**Python**

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[mcp]'
```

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
| Shared tools and access rules for chat and MCP servers |  |  | ✅ |
| Separate access to previews and actions |  |  | ✅ |
| Fresh approval when a preview changes |  |  | ✅ |

In an authenticated TypeScript route, `return agent.runStreamed(request).toResponse()`
streams progress over SSE. The answer arrives after review.
In Python, use [`agent.handle`](docs/python/api.md#agenthandle) to serve a validated
stock card over JSON and SSE. Both SDKs support [approved changes over MCP](docs/sdk-differences.md).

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
| Examples | [Browse examples](docs/typescript/examples.md) | [Browse examples](docs/python/examples.md) |
| API reference | [Agent API](docs/typescript/api.md) | [Agent API](docs/python/api.md) |

- [How a turn works](docs/architecture.md)
- [Shared tool contract](docs/tool-contract.md)
- [SDK differences](docs/sdk-differences.md)
