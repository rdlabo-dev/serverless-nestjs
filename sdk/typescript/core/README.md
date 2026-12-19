# @agent-inside/core

Your booking screen already knows which tables are available. Wrap its
lookup in a tool and ask “A table for four tonight?” Then ask “For six?”
Agent Inside keeps the conversation in a thread and calls your lookup
with the party size the model supplies.

## First lookup with OpenRouter

Use Node.js 22.19 or newer on the server. This example uses the direct
Chat Completions adapter and Zod to validate the lookup input.

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

**Running this example sends paid requests to OpenRouter.**

Choose a model and endpoint that support forced function selection and
`parallel_tool_calls`. Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` on
the server. Save this file as `first.mjs` and run `node first.mjs`.

```js
import { ToolKind, createAgent, tool } from '@agent-inside/core';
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

const venue = {
  findTables(guests = 2) {
    if (guests > 6) return [];
    return guests <= 4 ? ['7 pm', '8 pm'] : ['8 pm'];
  },
};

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

const chat = createAgent({ model, tools }).startThread();
for (const question of ['A table for four tonight?', 'For six?']) {
  const turn = await chat.run(question);
  if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);
  console.log(turn.text); // “7 or 8 pm” then “Only 8 pm”
}
```

Expect **7 or 8 pm** for four and **only 8 pm** for six. Change the times in
`venue.findTables` and ask again. Model wording can vary.

## Next steps

- [Scope a lookup to the current user](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/http.md#pass-private-context-to-a-read) before replacing the sample times with real data.
- [Continue the conversation](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/conversations.md#continue-a-thread) across requests.
- [Choose a provider](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/providers/README.md). Custom providers can use the root entry with Core alone.
- [Share tools and permissions](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/typescript/shared.mjs) across chat and MCP.

[Public API](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/api.md) · [Peer dependencies](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/api.md#compatibility-before-10) · [Source map](https://github.com/rdlabo-dev/agent-inside/blob/main/sdk/typescript/core/src/README.md)

## Upgrading tools

Define operations with Core and supply them to the model adapter. An action with just `preview` offers a quote in chat and requires approval to execute.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/tool-migration.md).
