# OpenAI-compatible Chat Completions

Keep `tools` from the [table lookup](../README.md#ask-about-a-table) in scope
and replace the model connection with your endpoint.

Connect a text model that supports function calling, forced function selection
and parallel call controls. Supply a trusted API root including its version.
The adapter appends `/chat/completions`. Use HTTPS for remote services.
This example sends paid requests when you run it.

```ts
import { createAgent } from '@agent-inside/core';
import { openAICompatible } from '@agent-inside/core/provider';

const model = openAICompatible({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY!,
  model: process.env.OPENROUTER_MODEL!,
});
const agent = createAgent({ model, tools });
const result = await agent.run('A table for four tonight?');
console.log(result.finishReason, result.text, result.usage.totalTokens);
```

The TypeScript adapter uses fetch and the existing direct provider contract.
It requires no AI SDK or OpenRouter client. For Python, follow the
[wheel and HTTPX example](../../python/README.md#connect-a-chat-completions-model).

- All generation tiers use the configured model. Reviews use separate requests
  to the same endpoint. The optional `reviewer` model also handles TypeScript
  routing decisions. It receives the evidence needed for each decision.
- TypeScript uses terminal functions for final replies. Python also accepts
  completed assistant text. Both leave dispatch and authorization with the
  existing agent runtime. A reviewer verdict cannot approve a write.
- Requests are non-streaming. TypeScript forwards the abort signal and uses
  `max_completion_tokens` when an output limit is configured. The endpoint
  must support that field to enforce the limit.
- Usage includes generation and review. Missing counts or prices can leave
  totals unknown. This adapter does not download a pricing catalog.
- Keep the check for the agent finish reason. An individual model response
  with `finish_reason: "tool_calls"` is an intermediate step.


## Choose a reviewer

Use `createAgent({ model, reviewer })` to connect two direct models. Each may
use its own API root, model identifier and credentials. Only choose a trusted
review endpoint that may receive the question, conversation and evidence.
For the root entry, migrate `createAgent({ provider })` to `createAgent({ model: provider })`.
The old key is rejected. Keep `provider` for `@agent-inside/core/ai-sdk` and
the lower-level structured APIs. For a tiered connection, use
`createAgent({ model, models: { routine: 'small', reasoning: 'medium', advanced: 'large' } })`
with IDs declared by that connection.

For built-in decisions a single effective model skips difficulty prediction
when there are no additional routing questions. A simple answer now takes
two requests, generation and review. Read selection, constraints, explicit
classification and multi-model routing retain their classifiers.
### Migrating independent reviewers

Classification now stays on the primary connection, even if a separate
reviewer used to receive those requests. Check that the primary endpoint may
receive the routing questions and their context. An explicit classifier runs
even with one model. The connection-level `reviewer` string selects a model
on that same endpoint for classification and default review. An agent-level
`reviewer` overrides only review, using its own endpoint and credentials.

To require classification, pass `decide` to `defineProvider` or supply a direct
`{ models, jev, transport }` connection. Spreading a built-in connection and
wrapping or replacing its `jev` preserves the built-in routing policy. If you
previously replaced `jev` that way to force classification, register it as
`decide` instead.

Review still runs independently. A missing verdict never becomes acceptance.

For server-side diagnostics inspect `result.usage.calls` by stage.
A failure can include `failure` and `retryAfterMs`. A delay is informational
and does not authorize retrying a whole turn. Check the terminal status
before displaying a response.
