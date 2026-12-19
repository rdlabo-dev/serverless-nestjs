# Agent Inside

**Let users ask what would change, then decide whether to go ahead.**

Agent Inside is a TypeScript and Python library for adding AI chat to existing
apps. Define a tool once. The harness reviews calls and answers, runs the
tool loop and pauses for approval when required. You can share the same
lookups with external assistants over MCP.

[Try the Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/) ·
[TypeScript](#typescript) · [Python](#python)

Choose **Walkthrough** → **Preview** → **Reserve**. The preview shows how
reserving a bottle would change stock from 12 to 11. Reserve asks for
confirmation and stops before writing. No API key required.

## From questions to actions

A guest has a booking for two at ¥11,500. Your service can already quote a
new price and save a change. In TypeScript, register both functions as one
action and attach a conversation store with locking for approval.

```ts
const update = tool({
  kind: ToolKind.Action,
  description: 'Change the party size of the selected booking',
  inputSchema: z.strictObject({ guests: z.int().min(1) }),
  preview: quoteBooking,
  execute: changeBooking,
});

const agent = createAgent({ model, tools: { update } })
  .threads({ conversations }, { version: 'booking-v1' });
```

In the guest’s thread, call `thread.run()`. When it pauses, show the
preview in your app and pass the guest’s decision to `thread.resume()`.
See the full approval flow in [TypeScript](docs/typescript/confirmation.md)
or [Python](docs/python/confirmation.md).

| Guest request | What happens in the app |
| --- | --- |
| “What would four cost?” | Chat uses the preview to quote ¥19,500. The booking stays at two. |
| “Change my booking to three.” | The guest sees two → three guests and ¥11,500 → ¥15,500, then chooses whether to confirm. |
| Confirm | The harness rechecks the preview. A new price requires fresh approval. Otherwise the service checks the version and saves the change. |

The preview returns the proposed changes and a revision without writing.
Your service rechecks access and saves the change and receipt together
under a unique operation ID so a retry cannot apply it twice.

## How the harness runs a turn

The model proposes a step. The reviewer checks the call against the request
or the answer against the results. The [shared Rust runtime](runtime/BOUNDARIES.md)
decides whether to execute, retry, pause or stop.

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

- **Tool review.** Input and output schemas help the reviewer see why a
  booking ID is needed for a quote. A staff lookup might pass the same
  access checks and still be irrelevant.
- **Execution.** Independent reads can run in parallel. The quote waits for
  the booking ID. Retries use the remaining steps and token budget.
- **Recovery.** If a response is lost after saving, the harness can use
  your service’s receipt to recover the outcome without repeating the write.

## Why Agent Inside?

| What you need | What the harness handles | What your app provides |
| --- | --- | --- |
| Answer from live data | Tool selection, retries and answer review | Authorized lookups and their results |
| Let users explore a change | A chat preview derived from the action | A side-effect-free quote |
| Confirm the exact change | Pause, recheck and ask again if terms change | Confirmation UI and a versioned write |
| Serve chat and MCP | Reuse the lookup definition across both | Caller identity and access rules |

Chat streams progress and releases the answer after review. If you only
need an MCP server, you can use the tools directly without a model.

The external assistant runs its own model loop. MCP exposes the tools you
register. To offer a quote over MCP, register a read that reuses the pricing
logic. Automatic previews are available only in chat.

## Getting started

### TypeScript

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

#### Define your first lookup

Use a `venue` the caller can access. The [TypeScript quickstart](docs/typescript/README.md)
shows how to set up `model` and run the example. Live generation and review calls may incur charges.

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

#### Share the lookup over MCP

Reuse the same `tools` object. Authorize each request before exposing
the venue’s tools to the external assistant.

```sh
npm install @agent-inside/mcp
```

```js
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
```

### Python

Use CPython 3.12+ on Linux (x86_64, arm64), macOS arm64 or Windows x86_64.
For both chat and MCP, use `[chat,mcp]` in place of `[chat]`.

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[chat]'
```

#### Define your first lookup

Use a `venue` the caller can access. The [Python quickstart](docs/python/README.md)
shows how to set up `model` and run the example. Live generation and review calls may incur charges.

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

#### Share the lookup over MCP

Use the `tables` function above for a single venue behind authentication middleware.

```python
from agent_inside.mcp import create_mcp_server

app = create_mcp_server(
    "restaurant", allowed_hosts=["booking.example.com"],
    tools=lambda request: [tables] if request.state.user.can_view(venue) else [],
)
```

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
