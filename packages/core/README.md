# @agent-inside/core

**Define tools once. Use them in your app and over MCP.**

Built-in agent runtime, authorization, and conversation management.

Install `ai@^6.0.191` and `zod@4` for the root import. The [peer table](../../docs/README.md#compatibility-before-10) covers standalone entry points.

```js
import { createAgent } from '@agent-inside/core';

const agent = createAgent({ provider, tools });
const turn = await agent.run('How many red bottles are in stock?');
console.log(turn.text);
```

See the [getting started guide](../../README.md#try-it-offline)
for a runnable example, [public API](../../docs/api.md)
for the runtime contract and [source map](src/README.md) for implementation details.
