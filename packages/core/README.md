# @agent-inside/core

Add an agent to an existing JavaScript or TypeScript app. Start with a
function your server already uses. Your service decides which records the
signed-in user can read and checks permissions again before any write.

## First lookup with OpenRouter

Use Node.js 20 or newer on the server. This example uses the direct
Chat Completions adapter and Zod to validate the lookup input.

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

**Running this example sends paid requests to OpenRouter.** To try it without
a key, use the [offline examples](https://github.com/rdlabo-dev/agent-inside/blob/main/README.md#try-it-offline).

Choose a model and endpoint that support forced function selection and
`parallel_tool_calls`. Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` on
the server. Save this file as `first.mjs` and run `node first.mjs`.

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
  description: 'Look up the number of bottles in stock by color.',
  inputSchema: z.strictObject({ color: z.enum(['red', 'white']) }),
  execute: ({ color }) => ({ color, count: color === 'red' ? 12 : 4 }),
});

const agent = createAgent({ model, tools: { stock } });
const turn = await agent.run('Use stock to check how many red bottles we have.');
if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);
console.log(turn.text);
```

Expect **12 red bottles**. Change the count in `execute` and run again to see
the answer follow your data. Model wording can vary.

## Next steps

- [Scope a lookup to the current user](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/http.md#pass-private-context-to-a-read) before replacing the sample count with real data.
- [Continue the conversation](https://github.com/rdlabo-dev/agent-inside/blob/main/README.md#first-conversation) with a follow-up question.
- [Choose a provider](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/providers/README.md). Custom providers can use the root entry with Core alone.
- [Share tools and permissions](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/shared.mjs) across chat and MCP.

[Public API](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/api.md) · [Peer dependencies](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/README.md#compatibility-before-10) · [Source map](https://github.com/rdlabo-dev/agent-inside/blob/main/packages/core/src/README.md)

## Upgrading tools

Define operations with Core and supply them to the model adapter. Actions declare an approval policy.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/tool-migration.md).
