# OpenRouter

[Overview](../../README.md) · [Cloudflare AI](cloudflare.md) · [Stock tool](../../examples/support/inventory.mjs)

The [AI SDK provider](https://github.com/OpenRouterTeam/ai-sdk-provider)
handles answer generation. The [Decisions client](https://openrouter.ai/typesafe/jev-1.14)
uses Jev for routing and review. Configure both on the server.

With the local core package installed, add the AI SDK 6 compatible clients:

```sh
npm install ai@^6.0.191 zod@4 @openrouter/ai-sdk-provider@2.9.1 @openrouter/sdk@1.4.25
```

Run this module beside `inventory.mjs` with `OPENROUTER_API_KEY` set.
It calls external services and can incur charges.

```js
import { createAgent } from '@agent-inside/core/ai-sdk';
import { openRouter } from '@agent-inside/core/openrouter';
import { tools } from './inventory.mjs';

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error('Set OPENROUTER_API_KEY');

const agent = createAgent({ provider: openRouter(key), tools });

const thread = agent.startThread();
const first = await thread.run('Use stock to check SKU red.');
const next = await thread.run('Compare the previous count with the current count.');
console.log(first.text, next.text, next.usage);
```

The default tiers are `openai/gpt-4o-mini`, `openai/gpt-4o` and
`openai/gpt-5`. Jev considers the question and recent turns. Each call
returns its own usage, including checks before execution and delivery.

For custom credentials, deadlines or a different endpoint, build the
connection with your own clients.

```js
import { openRouterProvider } from '@agent-inside/core/openrouter';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { OpenRouter } from '@openrouter/sdk';

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) throw new Error('Set OPENROUTER_API_KEY');
const chat = createOpenRouter({ apiKey });
const client = new OpenRouter({ apiKey });
const provider = openRouterProvider(chat, client.alpha.decisions);
```

`openRouterJev` defaults to `typesafe/jev-1.14`. It accepts the official
client's `alpha.decisions` resource, so the app controls authentication,
timeouts and SDK updates. The alpha endpoint can change independently of chat.
Jev receives model-visible context and proposed actions or replies for review.
Only expose data authorized for both services.

When OpenRouter reports costs for all samples, `usage.cost` sums them.
For missing charges the default catalog supplies estimates for eligible models.
Optional [rates](../usage.md#usage-and-cost) cover gaps such as Jev.
Set `openRouter(key, { pricing: false })` to skip catalog requests.
Check [turn.finishReason](../api.md#completion-and-recovery) and record observed usage even when generation fails.

Using [Cloudflare AI Gateway for OpenRouter](https://developers.cloudflare.com/ai-gateway/usage/providers/openrouter/)?
Set the chat provider's `baseURL` to the gateway's OpenRouter endpoint.
The Decisions client still sends its own requests separately.
