# Vercel AI Gateway

[Overview](../../README.md) · [Stock tool](../../examples/typescript/support/inventory.mjs)

Install core with `ai@^6.0.191` and `zod@^4.5.4`. Set `AI_GATEWAY_API_KEY` on
the server. This preset takes an explicit Gateway API key, including on
Vercel. It makes paid requests. No OpenRouter or Workers credentials are
needed.

Save this module beside `inventory.mjs`. The provider can be shared across
requests. Create the tools and thread for the authorized conversation.

```js
import { createAgent } from '@agent-inside/core/ai-sdk';
import { vercelGateway } from '@agent-inside/core/vercel';
import { tools } from './inventory.mjs';

const key = process.env.AI_GATEWAY_API_KEY;
if (!key) throw new Error('Set AI_GATEWAY_API_KEY');
const provider = vercelGateway(key);

const agent = createAgent({ provider, tools });
const thread = agent.startThread();
const turn = await thread.run('How many bottles of SKU red are in stock?');
console.log(turn.text, turn.usage.totalTokens, turn.usage.cost);
```

For a server, replace the sample stock fixture with a user-scoped reader.
[Bind the thread store](../conversations.md#continue-a-thread) to the
same user and tenant before resuming across requests.

The preset sends classification and review to `typesafe-ai/jev` through
[Vercel's Decisions API](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-decisions).
AI SDK 6 handles generation and tool calls. The default tiers are
`openai/gpt-4.1-mini`, `openai/gpt-4.1` and `openai/gpt-5`. Override a
tier with `createAgent({ provider, tools, models: { routine: 'openai/gpt-4.1' } })`.

Reported Gateway charges include decisions and generations. If any charge
is unavailable and no matching [rates](../usage.md#usage-and-cost)
were supplied, the whole turn's cost is `null`.
