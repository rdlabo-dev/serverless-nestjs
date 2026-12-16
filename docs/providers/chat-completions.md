# OpenAI-compatible Chat Completions

Connect a text model that supports function calling, forced function selection
and parallel call controls. Supply a trusted API root including its version.
The adapter appends `/chat/completions`. Use HTTPS for remote services.
This example sends paid requests when you run it.

```ts
import { createAgent } from '@agent-inside/core';
import { openAICompatible } from '@agent-inside/core/provider';

const provider = openAICompatible({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY!,
  model: process.env.OPENROUTER_MODEL!,
});
const agent = createAgent({ provider });
const result = await agent.run('Explain inventory turnover in one sentence.');
console.log(result.finishReason, result.text, result.usage.totalTokens);
```

The TypeScript adapter uses fetch and the existing direct provider contract.
It requires no AI SDK or OpenRouter client. For Python, follow the
[wheel and HTTPX example](../python.md#connect-a-chat-completions-model).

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
