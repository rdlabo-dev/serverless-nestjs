# Vercel AI Gateway

Keep the `tools` from the [table lookup](../README.md#ask-about-a-table).
Use the AI SDK entry point to send the conversation through your gateway.

Install core with `ai@^6.0.191` and `zod@^4.5.4`. Set `AI_GATEWAY_API_KEY` on
the server. This preset takes an explicit Gateway API key, including on
Vercel. It makes paid requests. No OpenRouter or Workers credentials are
needed.

The provider can be shared across
requests. Create the tools and thread for the authorized conversation.

```js
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { vercelGateway } from '@agent-inside/core/vercel';

const key = process.env.AI_GATEWAY_API_KEY;
if (!key) throw new Error('Set AI_GATEWAY_API_KEY');
const provider = vercelGateway(key);

const agent = createAgent({ model: aiSdk(provider), tools });
const thread = agent.startThread();
const turn = await thread.run('A table for four tonight?');
console.log(turn.text, turn.usage.totalTokens, turn.usage.cost);
```

For a server, replace the sample venue with a user-scoped reader.
[Bind the thread store](../conversations.md#continue-a-thread) to the
same user and tenant before resuming across requests.

The preset sends classification and review to `typesafe-ai/jev` through
[Vercel's Decisions API](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-decisions).
AI SDK 6 handles generation and tool calls. The default tiers are
`openai/gpt-6-luna`, `openai/gpt-6.1-terra` and `openai/gpt-6.3-astra`. Override a
tier with `aiSdk(provider, { routine: 'openai/gpt-6.1-terra' })`.

Reported Gateway charges include decisions and generations. If any charge
is unavailable and no matching [rates](../usage.md#usage-and-cost)
were supplied, the whole turn's cost is `null`.
