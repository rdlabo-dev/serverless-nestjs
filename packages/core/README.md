# @agent-inside/core

**Define tools once. Use them in your app and over MCP.**

Built-in agent runtime, authorization, and conversation management.

```js
import { createAgent } from '@agent-inside/core';

const agent = createAgent({ provider, tools });
const turn = await agent.run('How many red bottles are in stock?');
console.log(turn.text);
```

See the [getting started guide](../../README.md#try-it-offline)
for a runnable example, [public API](../../docs/api.md)
for the runtime contract and [source map](src/README.md) for implementation details.
