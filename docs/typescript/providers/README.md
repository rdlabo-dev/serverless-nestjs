# Choose a connection

Keep the [table lookup](../README.md#ask-about-a-table) when you switch
models. Choose the connection your server already has.

Start with the [direct Chat Completions adapter](chat-completions.md) if
your endpoint supports forced function selection and `parallel_tool_calls`.
If your app already uses an
AI SDK model, keep it and use the [AI SDK adapter](#ai-sdk). Both paths
accept the same application tools.

| Implementation | Answer models | Classification and review (Jev) |
| ------------------------------------------ | ---------------------------------------- | ---------------------------------------- |
| [Chat Completions](chat-completions.md) | OpenAI-compatible text model | Separate function call on the same or another endpoint |
| [AI SDK](#ai-sdk)                          | One or more compatible tool-calling models | `aiSdkDecisions(model)` or your decision function |
| [OpenRouter](openrouter.md)    | OpenRouter AI SDK provider               | `openRouterJev(client.alpha.decisions)`  |
| [Vercel AI Gateway](vercel.md) | AI SDK Gateway                           | Gateway Decisions with `typesafe-ai/jev` |
| [Cloudflare AI](cloudflare.md) | Workers AI binding                       | `workersJev(env.AI, env.GATEWAY_ID)`     |

The root entry accepts direct providers without AI SDK or Zod.
For one AI SDK model, import `aiSdk` from `@agent-inside/core/ai-sdk`.
Keep the root factory and the same application tools.
No Cloudflare runtime or OpenRouter client is required by the core.

With a single model, automatic routing skips classification when there
is no read to select. Generation still runs. Proposed operations are reviewed before dispatch. An explicit
classifier still receives the request. The AI SDK preset needs a model
that can produce structured decisions. A custom `defineProvider` only needs `generate` and model capabilities.
The default decision adapter requests a single function named `decide`.
Supply `decide` explicitly to use a dedicated classification and review service.
The direct runtime requires function calling even for text replies.
Only tools declared as reads qualify for a required lookup. If none are
available, the run stops before another generation.

## What stays the same

Use `createAgent({ model, tools })` at the root for direct connections and `aiSdk(...)`. Register tools with `tool({ kind: ToolKind.Read, ... })`,
`ToolKind.Action` or `ToolKind.Proposal` on every preset. Use
`thread.run(message)` and read `turn.text`, `turn.usage` and
`turn.trace` across providers. Use [scoped threads](../conversations.md#continue-a-thread) for persistence.
A simple `budget: { limitTokens, usedTokens }` works across presets.

The root API returns a string in `text` for both `agent.run` and `thread.run`.
Both transports return [Action replies](../conversations.md#actions-and-existing-tools) directly.
Use [typed replies](../structured.md) for application-specific results.

## When the transport matters

|                       | AI SDK models, OpenRouter, Vercel            | Direct Workers binding                                                                                                 |
| --------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Application tools | Declare with Core `tool`                  | Declare the operation with `ToolKind`                                                                  |

For a project without AI SDK, use the [SDK-free Worker handler](../../../examples/typescript/worker.mjs).
Use `enabled` on application tools. For provider-executed tools, choose an agent with only the permitted tools before calling the provider.
Use a [screen plan](../screen.md) for UI proposals and per-screen presentation.

## AI SDK

Start with one AI SDK model that supports tool calls and structured output.
Use the same instance for all three tiers and for routing and review.
Each stage still makes its own billable call.

```ts
import { ToolKind, createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import type { LanguageModel } from 'ai';
import { z } from 'zod';

export function connect(languageModel: LanguageModel, count: (sku: string) => number) {
  const model = aiSdk(languageModel);
  const tools = {
    stock: tool({
      kind: ToolKind.Read,
      description: 'Check stock by SKU',
      inputSchema: z.object({ sku: z.string() }),
      outputSchema: z.number().int(),
      execute: ({ sku }) => count(sku),
    }),
  };
  return createAgent({ model, tools });
}
```

Switch to a direct connection by replacing the model construction and its import.
Keep the same catalog, authorization and approval storage. Configure review routing
and model tiers on the connection.

A single `aiSdk(languageModel)` skips difficulty-only classification, even when you wrap
`jev` for logging. To run an explicit classifier, pass `aiSdk({ models, jev })`.

For hosted tools, custom tiers or the OpenRouter and Vercel presets, use
`createAgent({ model: aiSdk(provider), tools })`.
For example, the provider can supply
`{ models: { routine, reasoning, advanced }, jev: aiSdkDecisions(reviewer) }`.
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

## Connect your own model service

Use `defineProvider` from `@agent-inside/core/provider` to supply a decision
function and a tool-calling model. The adapter entry has no SDK dependency.

```ts
const model = defineProvider({
  models: 'inventory-model',
  capabilities: { 'inventory-model': { tools: true, maxOutputTokens: true } },
  decide,
  generate,
});
const agent = createAgent({ model, tools });
```

`decide(input, signal)` answers the supplied choice questions for routing and
review. `generate(query)` receives the selected model, messages in `input`,
tool declarations, an optional required tool name and the cancellation signal.
Return calls with parsed arguments and report token usage on both paths.
Enforce `query.maxOutputTokens` whenever supplied.

For tiered routing, pass `models: { routine, reasoning, advanced }` and declare
capabilities for each model ID. The runtime promotes a tier to the next capable
tier before classification, including for retries and summaries. The advanced
tier must support tools because even the final reply uses a tool. If it cannot
enforce an explicit output cap, the run is rejected before inference.

## Attachments with AI SDK models

Declare the accepted MIME types and total byte limit for each eligible model.
Use the model ID reported by the SDK. Keep IDs unique across providers.

```ts
const agent = createAgent({
  model: aiSdk({
    models: { routine: small, reasoning: vision, advanced: vision },
    jev,
    media: { [vision.modelId]: { mediaTypes: ['image/png'], maxBytes: 500_000 } },
  }),
});

const result = await agent.run({
  content: [
    { type: 'text', text: 'Describe the label.' },
    { type: 'image', mediaType: 'image/png', data: pngBytes },
  ],
});
```

Use trusted, validated bytes (`Uint8Array`) for image, audio and file parts.
The host verifies the file matches its declared MIME type. Each request accepts
up to 32 parts and 10 MiB of binary data. Provider prompt limits still apply.
If no model accepts all attachments, the request rejects before loading history.
For requests with attachments, any SDK `unsupported` warning stops generation.
Usage still counts. The runtime discards the answer and any proposed operations
because providers choose their own warning labels.
If the difficulty exceeds the available tiers, generation stops.

By default only the generation model receives the bytes. Text reviewers can check relevance
and business evidence but cannot verify a transcription or visual observation.
Conversation history keeps placeholders and the answer, which can include
sensitive information. Send the attachment again for a new inspection.
For recovery, configure [artifact storage](../execution.md#durable-attachments).

### Review images and audio

To check a transcription, visual observation or proposed operation against
the original input, opt in to a separate trusted reviewer. Declare its
accepted MIME types and total byte limit independently of generation.

```ts
import { createAgent } from '@agent-inside/core';
import { aiSdk, aiSdkDecisions } from '@agent-inside/core/ai-sdk';

const agent = createAgent({
  model: aiSdk({
    models: { routine: vision, reasoning: vision, advanced: vision },
    jev,
    media: { [vision.modelId]: { mediaTypes: ['image/png'], maxBytes: 500_000 } },
    reviewMedia: {
      mediaTypes: ['image/png'],
      maxBytes: 500_000,
      decide: aiSdkDecisions(trustedReviewer),
    },
  }),
});
```

Each proposal review can send the attachments again. Only configure a service
authorized to receive both the original input and the review evidence.
A custom decision callback receives a fresh ordered copy in `input.media`,
including text parts. Classification, compaction and text-only turns continue
to use `jev` without media. A review can reject an operation. Approval and
application permissions remain necessary for a write.

When enabled, media review requires every attachment to be an admitted image
or audio clip. A file part, an unsupported MIME type or an excessive byte count
rejects the request before inference. An SDK unsupported warning invalidates
the verdict and usage still counts. The operation cannot proceed on a
text-only fallback.

For a custom review callback, declare the provider with `satisfies ModelProvider`
from `@agent-inside/core/ai-sdk` so TypeScript infers the decision input and signal.

## Verify attachment support

After building, run `node --test sdk/typescript/core/test/media-providers.test.mjs`.
This checks the serialized requests from OpenAI Chat and Responses, Gemini,
Vertex Express, Anthropic and OpenRouter with an offline transport. It covers
JPEG, PNG, ordered pairs, action and answer review, and refusal to execute
after an invalid review. WAV checks cover Chat, Gemini, Vertex and OpenRouter.
An adapter accepting bytes does not establish a particular model's capabilities.

For a **paid**, opt-in check, prepare two synthetic solid blue images of the
same item. Supply a model configured for image input, tool calls and structured
review. Run each case separately under your provider's spending limits.

```js
import { readFile } from 'node:fs/promises';
import { checkLabels } from './eval/media.mjs';

const jpg = { mediaType: 'image/jpeg', data: await readFile('blue.jpg') };
const png = { mediaType: 'image/png', data: await readFile('blue.png') };
for (const images of [[jpg], [png], [jpg, png]]) {
  console.log(await checkLabels(model, images));
}
```

The check requires exactly one lookup for blue and a final count of 17.
For multiple images, say whether they show different products or different
views of one product. A completed run alone cannot establish a correct lookup.
