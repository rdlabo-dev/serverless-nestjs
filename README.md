# Agent Inside

**Your app already has a UI for humans. Give it one for AI.**

“What was the last song I saved?” A listener can ask inside your music app or
from an external assistant. Both can call the same function you use to
show their library.

Define your functions as tools once. Use them in an in-app assistant,
share selected tools over MCP, or do both. Your app decides what each
person can see and do. For a change, let people ask “What would happen?”
and review the consequences before they commit. The app checks the
current terms and records the write.

**[Try it without an API key](#try-it-offline)** · [Build an in-app agent](#first-conversation) · [Connect MCP only](sdk/typescript/mcp/README.md#connect-a-route) · [Python](#python)

[What we didn't build](#what-we-didnt-build) · [Upgrading existing tools and approvals](docs/tool-migration.md)

Source code · [TypeScript](sdk/typescript/) · [Python](sdk/python/) · [Shared Rust runtime](runtime/)

## Try it offline

Ask the same question as two listeners. With Node.js 22.19+ and npm, run
this [music example](examples/typescript/music.mjs) with scripted chat and a local MCP client.

```sh
git clone https://github.com/rdlabo-dev/agent-inside.git
cd agent-inside
npm ci
node examples/typescript/music.mjs
```

```text
Mia | Chat: Midnight Train | MCP: Midnight Train
Leo | Chat: Paper Planes | MCP: Paper Planes
```

Both paths use the same `lastSaved` tool. Change Mia’s song and run it again. Only her answers change. The app picks
the library from the session. The tool takes no user ID.

**Try it in your app.** Pick a question people already open your app to answer.
A traveler might ask “Which terminal do I fly from?” A language learner might
ask “Which words did I miss yesterday?” Start with the function behind that screen.

[More examples](docs/examples.md) · [Python offline setup](docs/python.md)

## First conversation

### JavaScript and TypeScript

These examples target 0.2.0. Until it is published, use the
[offline example](#try-it-offline) from the checkout. For an existing
0.1.0 deployment, [upgrade clients and drain pending writes](docs/tool-migration.md)
before switching servers.

For a live model, try a two-turn conversation with sample inventory data.
The first question needs a lookup. The second uses the answer in the same conversation.

Install Core in your Node.js server project. The stock example also uses Zod for input validation.

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

Choose a [model and endpoint](docs/providers/chat-completions.md) that support
forced function selection and `parallel_tool_calls`. Set `OPENROUTER_API_KEY`
and `OPENROUTER_MODEL` on the server. Save this as `first.mjs` and run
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

Expect **12 bottles** followed by **6 remaining**. The second answer is
hypothetical. The count is still 12 because the only tool is a read.
The thread keeps the previous exchange. Give each user their own thread.
See [TypeScript setup](docs/README.md#typescript-setup) or
[choose another provider](docs/providers/README.md).

### Python

The Python binding uses the [Rust core](runtime/). The `agent-inside` wheel targets
CPython 3.12 on Linux x86_64 (manylinux) and macOS arm64. The [Python guide](docs/python.md) includes a working
SQLite database and an offline provider. No Node.js installation is required.

Ask for counts of red and white bottles in one question. The agent uses the
function’s type hints and docstring to describe the tool to your provider.

```python
from agent_inside import Agent

async def compare(db, model):
    def stock(sku: str) -> int:
        """Count bottles on hand by SKU."""
        return db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?", (sku,)
        ).fetchone()[0]

    agent = Agent(model=model, tools=[stock])
    return await agent.run("赤と白の在庫をそれぞれ教えて")
```

The [complete example](examples/python/inventory.py) reads **12 red** and **4 white**
bottles. Use the [Chat Completions adapter](docs/python.md#connect-a-chat-completions-model) for generation and review. Before the first PyPI release,
[build the wheel locally](docs/python.md#install-from-source) with Rust.

## Use the same tool over MCP

For MCP alone, [connect a route in your backend](sdk/typescript/mcp/README.md#connect-a-route).
You only need the `stock` definition and its `tool`, `ToolKind` and `z` imports
from the JavaScript example. Skip model setup and the API key.

If you followed the chat example, run `npm install @agent-inside/mcp`
and pass the same `stock` tool to the server.

```js
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'inventory', version: '1', tools: { stock } });
```

Authenticate each request and grant access to the tools that user may call.
An MCP client can call `stock` directly, without a model.
See the [HTTP handler](sdk/typescript/mcp/README.md#connect-a-route) and
[shared permissions example](examples/typescript/shared.mjs).

## What happens if I reserve a bottle?

Register the [reservation action](examples/typescript/approval.mjs) once in a
permission catalog for chat and MCP.

```ts
import { createToolCatalog } from '@agent-inside/core/tools';

const tools = createToolCatalog({
  reserve: {
    tool: reserve,
    permissions: ['booking.write'],
    preview: { permissions: ['booking.view'] },
  },
});
```

A viewer can ask what would change through `preview_reserve`. Someone
with both grants can request a reservation directly. The framework
explains the available choices to the model. The app still checks
access, shows the current terms and collects approval. The booking service
must check the approved version and deduplicate the write by its business
key. Omit the catalog's `preview` property if the display must stay private.

The offline demo uses this catalog for two people. Leo can preview the
change and saves zero bookings. Mia can request the reservation. Only
her explicit approval saves one booking.

Run `node examples/typescript/approval.mjs` after building to try the [two steps](examples/typescript/approval.mjs).
See [what callers may see](docs/tools.md#ask-what-would-change) and
[how to handle a lost response](sdk/typescript/mcp/README.md#bound-tool-results).

## What we didn't build

- **A chat UI you have to adopt.** Show a reply in your existing screen,
  [suggest form values](docs/screen.md) or use your own confirmation dialog.
- **A second user directory.** Keep your login and membership checks.
  [Limit the tools each user can call](docs/http.md#per-user-tool-permissions)
  and check record access in your service.
- **A workflow language.** Reuse the function behind a button so the same
  rules apply when an agent calls it.
- **A required agent server.** Run the agent in your existing
  [HTTP handler](docs/http.md#serve-an-existing-agent) or
  [NestJS application](sdk/typescript/nestjs/README.md).

## Build your integration

- [Connect a provider](docs/providers/README.md) and [stream progress](docs/api.md#streaming).
- [Keep conversation history](docs/context.md) and [restrict tools per user](docs/http.md#per-user-tool-permissions).
- [Require approval for writes](docs/confirmation.md) and [set spending limits](docs/usage.md).
- [Inspect the decision loop](docs/architecture.md#the-turn-loop) and [test recovery](docs/execution.md).

In chat, the model proposes a call, the runtime validates it and a reviewer
checks it against the request. A read feeds the next step. A published preview
is a read. An explicit change request can go straight to the action, which
handles any required confirmation. MCP clients run their own loop. In both paths your
service must check permissions and business rules at commit time.

Core bundles the [shared Rust runtime](runtime/) as WebAssembly.
Swift and Kotlin exercise it in desktop replay tests. Mobile SDKs and a Capacitor
plugin are not available yet.

[Developer guide](docs/README.md) · [API reference](docs/api.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
