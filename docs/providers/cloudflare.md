# Cloudflare AI

[Overview](../../README.md) · [OpenRouter](openrouter.md) · [Stock tool](../../examples/support/inventory.mjs)

## Direct binding

Use the same provider and tools pattern as OpenRouter and Vercel.
Install `zod@4` for the Workers AI binding. It validates the provider response without the AI SDK.
Configure your Worker's `AI` binding and `GATEWAY_ID`, then enable Jev
on the gateway. The binding handles classification, generation and review.

```js
import { createAgent } from '@agent-inside/core';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { tools } from './inventory.mjs';

// Inside the authenticated Worker handler, where env is available.
const provider = workersProvider(env.AI, env.GATEWAY_ID);
const agent = createAgent({ provider, tools });
const thread = agent.startThread();
const turn = await thread.run('How many red bottles?');
console.log(turn.text, turn.usage.totalTokens);
```

Keep imports at module scope and run the example inside your handler.
Replace the sample inventory with an authorized
service and [scope the store](../conversations.md#continue-a-thread)
for follow-ups. Use `turn.text` for display. After an action, the model
drafts a reply from the operation name, public status and any fields explicitly selected by `toModelOutput`. Reviewing or
correcting that draft cannot repeat the write. If the draft is unavailable,
the runtime uses a short status message.

To skip the AI SDK dependency entirely, use the [direct Worker handler](../../examples/worker.mjs)
with `createStructuredAgent` and Zod 4. The restaurant app uses a [custom request
schema and scoped SDK tools](../tools.md#define-tools-that-share-a-scope)
over the same Workers transport.

The direct preset uses `gpt-6-luna`, `gpt-6.1-terra` and `gpt-6.2-astra`.
Your gateway must have access to the selected models. Override any tier
with `models: { routine: 'your-model-id' }` using an ID without the `openai/` prefix.
For custom request bodies, use the [screen example](../screen.md#use-a-custom-request-and-propose-screen-actions).
The default output
limits are 1,200 tokens for routine and 2,400 for the other tiers.
Override `maxOutputTokens` or supply per-model `settings` if necessary.

The restaurant app passes an absolute deadline
and resolves private tool context after checking membership. The core handles JSON, streaming and checkpoint
delivery. The app selects its accepted HTTP format and maps application
errors. A single monthly reservation covers classification, retry, review
and any summary update.

## Use the handler with Hono

In an existing Hono Worker, copy [worker.mjs](../../examples/worker.mjs)
beside your entry point. Install Core and `zod@4` and configure the direct
binding above. Register this route after your authentication middleware.
The middleware must set `readStock` to a function scoped to the current
user and shop. Leave the request body unread for the handler.

```js
import { answerStock } from './worker.mjs';

app.post('/stock', (c) => answerStock(c.env, c.req.raw, c.get('readStock')));
```

Send a JSON POST with `{"message":"How many red bottles?"}` and read
`data.message` on success. The live route uses Workers AI. To check the
handler offline from the repository root after `npm ci`, run
`node --test packages/core/test/worker.test.mjs`. The test supplies a fake
binding and checks that invalid call IDs prevent inventory reads.

## Alternative with HTTP credentials

This Worker uses its AI binding for [Jev](https://developers.cloudflare.com/ai/models/typesafe/jev-1.14.0/)
and the [Workers AI Chat Completions endpoint](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/)
for answer generation. The AI SDK provider handles the wire format.
This path uses both a binding and HTTP credentials. [The restaurant app](#direct-binding)
uses the binding for both.

## Worker setup

With the local core package installed, add the host dependencies:

```sh
npm install ai@^6.0.191 zod@4 @ai-sdk/openai-compatible@2.0.96
```

Add the binding to your Worker's `wrangler.toml`:

```toml
[ai]
binding = "AI"
```

Set `ACCOUNT_ID` and `GATEWAY_ID` in the Worker environment. Configure
`AI_TOKEN` as a Worker secret with Workers AI access. Enable Jev on the
gateway and choose three available tool-calling model IDs in
`ROUTINE_MODEL`, `REASONING_MODEL` and `ADVANCED_MODEL`.
For example, [Llama 3.3 70B](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/)
supports function calling.

## Application code

Place this module beside `inventory.mjs`. Call `askStock` in an authenticated
handler with durable storage and a trusted session. Keep the returned
`threadId` in that session after a successful turn.

```js
import { createAgent } from '@agent-inside/core/ai-sdk';
import { workersJev } from '@agent-inside/core/cloudflare';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { tools } from './inventory.mjs';

export function askStock(env, question, storage, session) {
  const chat = createOpenAICompatible({
    name: 'workers-ai',
    baseURL: `https://api.cloudflare.com/client/v4/accounts/${env.ACCOUNT_ID}/ai/v1`,
    apiKey: env.AI_TOKEN,
  });
  const agent = createAgent({
    provider: { model: chat, jev: workersJev(env.AI, env.GATEWAY_ID) },
    models: {
      routine: env.ROUTINE_MODEL,
      reasoning: env.REASONING_MODEL,
      advanced: env.ADVANCED_MODEL,
    },
    tools,
    storage,
  });
  return agent.run(question, { scope: [session.tenantId, session.userId], threadId: session.threadId });
}
```

The binding helper calls `typesafe/jev-1.14.0` and normalizes usage.
It disables gateway logs and caching for these decisions and sets a
1,800 ms request timeout. An unavailable classification selects reasoning.
An unavailable review cannot approve an action or answer. The runtime first reads the response cost. If absent, it waits up to 150 ms
for a matching gateway log when the response includes a log ID and the binding
supports lookup. It never enables logging. If no amount is available, optional
[rates](../usage.md#usage-and-cost) can supply estimates for Jev and each answer model.
Without a full breakdown, `usage.cost` is `null`.
