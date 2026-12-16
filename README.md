# Agent Inside

**Build an in-app AI agent with the functions you already have.**

A staff member opens your inventory screen and asks, “How many red bottles
do we have?” Agent Inside can call your stock lookup and check the answer
against the count it returns. Your app decides which store they can see.

“What if we use six?” is a calculation. “Set six aside” requests a change to stock.
You can offer the lookup alone, then add a reservation with a
[preview and confirmation](docs/confirmation.md) in your own UI.

| Start here | What you can use |
| --- | --- |
| [JavaScript / TypeScript](#javascript-and-typescript) | npm packages for chat, tools and MCP |
| [Python](#python) | Build a local wheel from source and register typed functions |
| [Try it offline](#try-it-offline) | Run chat and MCP with no API key |

## Breaking changes

Application tools now use the same [contract](docs/tool-contract.md) in chat,
structured plans and MCP. Import `tool` from `@agent-inside/core`, declare
the kind and choose an explicit approval policy for each action.
[Upgrade existing tools and pending approvals](docs/tool-migration.md)
before switching workers.

## First conversation

### JavaScript and TypeScript

This example gives an agent one read-only function. The first question needs
an inventory lookup. The second uses the answer in the same conversation.

Install Core in your Node.js server project. The stock example also uses Zod for input validation.

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

Save this as `first.mjs`, set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` on the server and run
`node first.mjs`. **This sends paid requests.** No repository files are needed.

```js
import { createAgent, tool, ToolKind } from '@agent-inside/core';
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

const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: ({ sku }) => ({ sku, count: sku === 'red' ? 12 : 0 }),
});

const agent = createAgent({ model, tools: { stock } });
const thread = agent.startThread();

const first = await thread.run('How many bottles of SKU red are in stock?');
if (first.finishReason !== 'completed') throw new Error(first.finishReason);
const next = await thread.run('If we use six of those, how many would remain?');
if (next.finishReason !== 'completed') throw new Error(next.finishReason);
console.log(first.text, next.text);
```

Choose a [function-calling model](docs/providers/chat-completions.md) with forced function selection.
Expect **12 bottles** followed by **6 remaining**. The second answer is
hypothetical. The count is still 12 because the only tool is a read.
The thread keeps the previous exchange. Give each user their own thread.
See [TypeScript setup](docs/README.md#typescript-setup) or
[choose another provider](docs/providers/README.md).

### Python

The Python binding uses the [Rust core](runtime/turn/). Build the wheel locally
with CPython 3.12 and Rust. The [Python guide](docs/python.md) includes a working
SQLite database and an offline provider. No Node.js installation is required.

Ask for counts of red and white bottles in one question. The agent uses the
function’s type hints and docstring to describe the tool to your provider.

```python
from agent_inside import Agent

async def compare(db, provider):
    def stock(sku: str) -> int:
        """Count bottles on hand by SKU."""
        return db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?", (sku,)
        ).fetchone()[0]

    agent = Agent(model=provider, tools=[stock])
    return await agent.run("赤と白の在庫をそれぞれ教えて")
```

The [complete example](runtime/turn/inventory.py) reads **12 red** and **4 white**
bottles. Use the [Chat Completions adapter](docs/python.md#connect-a-chat-completions-model) for generation and review. The wheel is currently
available from source only.

## Use the same tool over MCP

In the same Node.js project, run `npm install @agent-inside/mcp`.
Pass the same `stock` tool from the conversation above to both entry points.

```js
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'inventory', version: '1', tools: { stock } });
```

Authenticate each request and grant access to the tools that user may call.
An MCP client can call `stock` directly, without a model.
See the [HTTP handler](packages/mcp/README.md#connect-a-route) and
[shared permissions example](examples/shared.mjs).

## Try it offline

With Node.js 22.19+ and npm, run the following commands.
The chat uses scripted model responses. Both paths call the same inventory code.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
npm run example
npm run example:mcp
```

Chat prints `red: 12 bottles`. MCP lists `stock` and prints `Red bottles: 12`.
Change the count in [inventory.mjs](examples/support/inventory.mjs) and run
both again. [More examples](docs/examples.md) · [Python offline setup](docs/python.md)

## What we didn't build

- **A chat UI you have to adopt.** Show a reply in your existing screen,
  [suggest form values](docs/screen.md) or use your own confirmation dialog.
- **A second user directory.** Keep your login and membership checks.
  [Limit the tools each user can call](docs/http.md#per-user-tool-permissions)
  and check record access in your service.
- **A workflow language.** Write the reservation in your application code.
  The same function can check stock and enforce your rules whether a request
  comes from a button or an agent.
- **A required agent server.** Run the agent in your existing
  [HTTP handler](docs/http.md#serve-an-existing-agent) or
  [NestJS application](packages/nestjs/README.md).

## Build your integration

- [Connect a provider](docs/providers/README.md) and [stream progress](docs/api.md#streaming).
- [Keep conversation history](docs/context.md) and [restrict tools per user](docs/http.md#per-user-tool-permissions).
- [Require approval for writes](docs/confirmation.md) and [set spending limits](docs/usage.md).
- [Inspect the decision loop](docs/architecture.md) and [test recovery](docs/execution.md).

Model review can miss mistakes. Enforce permissions and validate business
rules in your own services, including when an approved write is committed.

The published npm packages run TypeScript. The [shared Rust runtime](runtime/turn/)
also has Swift and Kotlin desktop replay tests. Mobile SDKs and a Capacitor
plugin are not available yet.

[Developer guide](docs/README.md) · [API reference](docs/api.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
