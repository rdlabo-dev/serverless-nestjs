# @agent-inside/core

Give a JavaScript or TypeScript chat access to your own data. Register a tool
once and let the agent check each proposed call before it runs.

## First lookup with OpenRouter

Use Node.js 20 or newer on the server. Install the dependencies together.

```sh
npm install @agent-inside/core 'ai@^6.0.191' 'zod@^4.5.4' '@openrouter/ai-sdk-provider@^2.9.1' '@openrouter/sdk@^1.4.25'
```

**Running this example sends paid requests to OpenRouter.** To try it without
a key, use the [offline examples](https://github.com/rdlabo-dev/agent-inside/blob/main/README.md#try-it-offline).

Save this file as `first.mjs`, set `OPENROUTER_API_KEY` in your server environment
and run `node first.mjs`.

```js
import { tool, ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { openRouter } from '@agent-inside/core/openrouter';
import { z } from 'zod';

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error('Set OPENROUTER_API_KEY');

const stock = tool({
  kind: ToolKind.Read,
  description: 'Look up the number of bottles in stock by color.',
  inputSchema: z.strictObject({ color: z.enum(['red', 'white']) }),
  execute: ({ color }) => ({ color, count: color === 'red' ? 12 : 4 }),
});

const agent = createAgent({ provider: openRouter(key), tools: { stock } });
const turn = await agent.run('Use stock to check how many red bottles we have.');
if (turn.finishReason !== 'completed') throw new Error(turn.finishReason);
console.log(turn.text);
```

Expect **12 red bottles**. Change the count in `execute` and run again to see
the answer follow your data. Model wording can vary.

## Next steps

- [Continue the conversation](https://github.com/rdlabo-dev/agent-inside/blob/main/README.md#first-conversation) with a follow-up question.
- [Choose a provider](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/providers/README.md). Custom providers can use the root entry with Core alone.
- [Share tools and permissions](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/shared.mjs) across chat and MCP.

[Public API](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/api.md) · [Peer dependencies](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/README.md#compatibility-before-10) · [Source map](https://github.com/rdlabo-dev/agent-inside/blob/main/packages/core/src/README.md)

## Upgrading tools

Define operations with Core and supply them to the model adapter. Actions declare an approval policy.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/tool-migration.md).
