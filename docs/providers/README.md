# Choose a connection

[Developer guide](../README.md)

| Implementation                             | Answer models                            | Jev                                      |
| ------------------------------------------ | ---------------------------------------- | ---------------------------------------- |
| [AI SDK](#ai-sdk)                          | One or more compatible tool-calling models | `aiSdkDecisions(model)` or your decision function |
| [OpenRouter](openrouter.md)    | OpenRouter AI SDK provider               | `openRouterJev(client.alpha.decisions)`  |
| [Vercel AI Gateway](vercel.md) | AI SDK Gateway                           | Gateway Decisions with `typesafe-ai/jev` |
| [Cloudflare AI](cloudflare.md) | Workers AI binding                       | `workersJev(env.AI, env.GATEWAY_ID)`     |

All four use the same [stock tool](../../examples/support/inventory.mjs). Replace the
fixture with an authorized API call. The common root entry uses AI SDK 6 and Zod 4.
No Cloudflare runtime or OpenRouter client is required by the core.

## What stays the same

Use `createAgent({ provider, tools })` with `tool({ kind: ToolKind.Read, ... })`,
`ToolKind.Action` or `ToolKind.Proposal` on every preset. Use
`thread.run(message)` and read `turn.text`, `turn.usage` and
`turn.trace` across providers. Use [scoped threads](../conversations.md#continue-a-thread) for persistence.
A simple `budget: { limitTokens, usedTokens }` works across presets.

The root API returns a string in `text` for both `agent.run` and `thread.run`.
Use [typed replies](../structured.md) for application-specific results.

## When the transport matters

|                       | AI SDK models, OpenRouter, Vercel            | Direct Workers binding                                                                                                 |
| --------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Existing AI SDK tools | Accepted with SDK semantics                  | Declare the operation with `ToolKind`                                                                  |
| Action                | Status and fields allowed by `toModelOutput` | Same [action output](../conversations.md#actions-and-existing-tools). A rejected draft can fall back to a status message. |
| Reservations          | `reservedTokens` with `maxTurnTokens`        | `reservedResponseTokens` with `maxOutputTokens`                                                                        |

For a project without AI SDK, use the [SDK-free Worker handler](../../examples/worker.mjs).
The direct entry uses Zod 4 and accepts named definitions in an array.
Pass [allowedTools](../http.md#per-user-tool-permissions) per run to narrow the catalog.
Use a [screen plan](../screen.md) for UI proposals and per-screen presentation.

## AI SDK

Start with one AI SDK model that supports tool calls and structured output.
Use the same instance for all three tiers and for routing and review.
Each stage still makes its own billable call.

```ts
import { createAgent, type AgentTools } from '@agent-inside/core';
import { aiSdkDecisions } from '@agent-inside/core/ai-sdk';
import type { LanguageModel } from 'ai';

export function connect(model: LanguageModel, tools: AgentTools) {
  const models = { routine: model, reasoning: model, advanced: model };
  const provider = { models, jev: aiSdkDecisions(model) };
  return createAgent({ provider, tools });
}
```

To specialize later, replace individual entries in `models`. Keep the same
`tools` and `instructions`. Configure `jev` inside `provider`.
Choose models by capability and your actual rates. Place the cheapest
suitable model in `routine`. OpenRouter reads the model catalog by default. Pass `openRouter(key, { pricing: false })` to skip the catalog request.
If the catalog is unavailable or takes longer than one second, the runtime uses any manual rates and otherwise keeps the configured order.

The AI SDK adapter
asks for confidence on routing decisions. A missing score cannot select
the routine tier or force a particular read. Reviews remain categorical.

A custom Jev connection receives `{ state, questions }` and an optional
`AbortSignal` as its second argument
and returns `{ answers, tokens }` with optional model, input/output counts
and cost. See the linked provider examples for working configurations.

### Workers request deadlines

For the structured Workers AI provider, `workersProvider(ai, gatewayId, { deadlineMs: 100_000 })`
starts a fresh deadline per provider connection. Classification and generation
share the remaining allowance. The per-call `timeoutMs` still caps each generation.
Use either a relative duration or an absolute `deadline`. The gateway timeout
does not cancel application tools.
