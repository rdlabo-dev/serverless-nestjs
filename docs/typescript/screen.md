# Use a custom request and propose screen actions

Start with `createAgent({ model, tools })` for ordinary chat. Add a request
schema when your app needs a custom body or a proposal to edit a screen.
The [inventory example](../../examples/typescript/screen.mjs) shares a read with MCP.

## Register a catalog once

```ts
import { createAgent } from '@agent-inside/core';
import { z } from 'zod';

const agent = createAgent({
  model,
  tools: { stock },
  request: z.strictObject({ message: z.string().trim().min(1) }),
});
```

Authorize the caller in your route. If access is denied or the app can
answer without a model, return a response there. Otherwise call
`agent.handle(request, { context: session.shop })`. Each read evaluates
`enabled` against those private services. Omitting context or passing
`null` disables all application reads.

## Custom requests

Install `zod@^4.5.4` for the built-in screen controls and replies, even if your request uses another validator.
Supply a Standard Schema v1 that produces `{ message, controls? }`. For
example, use `z.object({ q: z.string() }).transform(({ q }) => ({ message: q }))`
to accept a search form. Core awaits validation once. Invalid input and
blank messages return HTTP 400.

- `agent.run(body, { context })` returns a turn or an error response.
- `agent.handle(request, { context })` delivers JSON or server-sent events.
- `agent.plan(body, { context })` lets the host inspect available tools
  without calling the model. Keep the plan on the server.

Pass only authorized prior messages in `history`. Core appends the current
question. Supply a trusted `calendar` for relative dates. The body cannot
set these options. An allowance accumulates across calls on this agent. Use a shared budget store across instances and separate accounts by trusted scope.

For a [read with an output schema](tools.md#restrict-a-screen-to-the-current-shop),
MCP returns the validated record. The screen uses that record as evidence
for a reviewed answer. Only include fields safe for both recipients.
MCP clients with a progress token receive the public tool label.

With automatic pagination, MCP receives pages. The screen uses the complete
validated result together with public turn data. If their combined size exceeds `maxToolOutputBytes`, the screen returns
`exhausted` without repeating the read or sending its contents to the model.
It never drafts from a partial page.

A plain string becomes a screen reply. A missing result requests a retry.

## Optional controls

Supply visible controls with unique nonnegative integer IDs, a `kind`
(`input`, `open`, `press` or `manual`) and model-safe labels. This adds
answer, clarification and blocker tools, plus `choose_control` and
`fill_form` when applicable. The model can propose a single action
or edits to distinct inputs. The UI confirms proposals and enforces
authorization on submission. The `screenStep()` schema from
`@agent-inside/core/context/schema` describes the reply shape.

## Structured replies in the restaurant app

Use [the structured example](../../examples/typescript/structured.ts) with Zod 4 and a direct
transport. The structured entry loads no AI SDK and needs no Workers binding.

```ts
import { ToolKind, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';

const lookup = tool({
  kind: ToolKind.Read,
  description: 'Look up stock by SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  outputSchema: z.object({ sku: z.string(), count: z.number().int() }),
  execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
});

const assistant = createAgent({
  model: provider,
  models,
  replies: {},
  tools: { lookup },
  instructions: 'Check inventory using the requested SKU and report the exact count.',
});
const { reply, usage } = await assistant.run('How many bottles of R12 are left?');
```

The read supplies evidence for the structured reply. Keep application-specific
formatting in the host when the UI needs a deterministic representation.

## Using a custom HTTP transport

For XHR or another transport that owns authentication, pass your application payload schema to
`createReplyDecoder({ replySchema, onProgress })` from `@agent-inside/core/client`.
Use `isEventStream(contentType)` to choose the decoding path and `AgentClientError.fromResponse(status, body)` for HTTP failures. Use `await decoder.finish(jsonText)` for JSON. For SSE call `decoder.cumulative(textSoFar)` on progress and
`await decoder.finish()` at EOF. The client awaits Standard Schema validation, including async transformations. Client schemas need no JSON Schema converter. Read your validated result from `data` and the separately validated usage and budget from `meta`.
A transactional quota store can import `mergeOutcomes` and the `Outcomes` type from `@agent-inside/core/structured`.


## Ground an answer in the selected record

Load the selected invoice with the caller's existing access check. Project
only the fields the model needs.

```ts
const invoice = await session.invoices.findVisible(id);
if (!invoice) return new Response(null, { status: 403 });
const { dueDate, total } = invoice;
return agent.handle(request, {
  context: session.shop,
  ephemeral: { invoice: { dueDate, total } },
});
```

The classifier sees recent dialogue and whether there is prior context.
The invoice fields go to generation and review. Private services stay in the host.
