# Use Agent Inside in your Node.js app

Ask for a table for four, then change the party size without repeating the question.

[Try the Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/)
with **TypeScript** and **Mock model**. Select **5 guests** to see the available times
narrow to 8 pm. No installation or API key is needed.

## Ask about a table

```sh
npm install @agent-inside/core 'zod@^4.5.4'
```

If you already have a [model connection](providers/README.md), use it in place
of the sample model. For an [AI SDK model](providers/README.md#ai-sdk), set `const model = aiSdk(languageModel)` and keep `createAgent` and the tools unchanged.

To try the whole conversation in one file, use Node.js 22.19+ and save the
following as `first.mjs`. Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`
on the server. Pick a Chat Completions model
with forced function selection and `parallel_tool_calls` support.
Run `node first.mjs`. **This makes paid requests**, including review calls.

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

The first answer should offer 7 and 8 pm. The second should offer only 8 pm.
Wording can vary. Change `guests <= 4` to `guests <= 6` and repeat the
conversation. Both parties should now have the same choice.

Now replace the second question with “For six tomorrow?” The sample
only knows tonight’s times. Check that the answer explains this limit
and makes no claim about tomorrow. See [how review works](../architecture.md#the-turn-loop).

## Use it in your app

Replace the sample venue with [a lookup scoped to the caller](http.md#pass-private-context-to-a-read).
Keep [each guest’s conversation](conversations.md) private. To let an external
assistant check the same times, [serve the lookup over MCP](mcp.md).

A lookup never holds a table. To change a booking, [ask for approval](confirmation.md).
