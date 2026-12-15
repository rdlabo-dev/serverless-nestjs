# @agent-inside/core

**Define tools once. Use them in your app and over MCP.**

```sh
npm install @agent-inside/core@0.1.0
```

Built-in agent runtime, authorization, and conversation management.

The root entry works with custom providers without AI SDK or Zod. Add `zod@^4.5.4` for the Workers AI binding.
For SDK models, install `ai@^6.0.191 zod@^4.5.4` and import `createAgent` from `@agent-inside/core/ai-sdk`. The [peer table](../../docs/README.md#compatibility-before-10) covers standalone entry points.

```js
import { createAgent } from '@agent-inside/core';

const agent = createAgent({ provider, tools });
const turn = await agent.run('How many red bottles are in stock?');
console.log(turn.text);
```

See the [getting started guide](../../README.md#try-it-offline)
for a runnable example, [public API](../../docs/api.md)
for the runtime contract and [source map](src/README.md) for implementation details.
