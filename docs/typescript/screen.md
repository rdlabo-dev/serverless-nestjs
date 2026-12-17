# Use a custom request and propose screen actions

“Put four on the form” should leave the guest on the booking screen with
the party size filled in. They can still change it or leave without saving.

Use this path when the app needs validated proposals for visible controls.
Core proposes a control or fields. The app owns the page, visibility,
permissions, localization, confirmation and submission. Plain conversation
and structured text replies require no screen configuration.

Use `tool({ kind: 'proposal', description, inputSchema })` for a proposal
without a handler. A proposed form value grants no permission to write.
For a [confirmed action](confirmation.md), show the interrupt summary,
changes and warnings again whenever its ID changes. Keep the approval
button separate from model-generated controls.

Start with the [inventory screen](../../examples/typescript/screen.mjs) to reuse a permissioned MCP read.
Use the [shared checks example](tools.md#define-tools-that-share-a-scope) with `assistant.handle(request)`. The `prepare` callback runs after input validation and rate limiting. Build its result from trusted settings and never spread the request into it.

For an answer that needs no model call, import `immediateReply` from
`@agent-inside/core/http` and return `immediateReply(data)` from `prepare`.
Supply the public reply fields your client expects. The handler sends JSON
with `meta.threadId` set to `null` and zero tokens, even when the client
accepts a progress stream. A raw `Response` is reserved for 4xx and 5xx errors.

- `prepare` returns a private `context` for tools. Returning `context: null` disables the entire registered tool map. To offer read-only renderers even without a selected record, return a separate read tool map from `presentation(input, context)`. These tools run outside the shared guard and receive no private context automatically. Use only authorized data in their closures. Portable reads can report display-safe progress with `await progress?.('inventory')` inside `execute(args, { context, progress })`.
- `facts` contains public routing hints. Use `selection: { kind: "invoice" }` for a selected record even on the first turn. The runtime does not infer selection from field names.
- Set `timeZone` once for calendar-aware requests. A trusted `calendar.today` or `calendar.timeZone` in `prepare` overrides the defaults for this turn. Tools and model input use the same date anchor. Keep `today` and `timeZone` out of your data to use these defaults.
- Put public evidence needed by every lookup in `sharedData`. The classifier still receives only routing facts. A lookup without `data` inherits the full turn input. Set `lookup.data` to limit it to those fields and shared evidence. Use `data: {}` for shared evidence alone. Explicit fields take precedence over shared defaults.
- A direct read inherits `readInstructions`, falling back to the turn's `instructions`. Use `instructions: { append: 'Preserve quantities in their original units.' }` to add a rule. A string replaces the domain instructions for that read.
- For a [tagged transcript](context.md), set `transcript: format` and use `prepare(input, question) { return { context: authorizedServices, data: { events: question.events } } }` if the events are safe to share. Core supplies the message and history.
- When supplying `history` manually, include the latest user message at the end of the authorized dialogue. Only role and content reach the classifier and model. Tool handlers receive validated input and the host context. Use `isolated: true` to exclude memory from a broader conversation. The runtime uses validated controls, memory and observation IDs when present. Authorize proposals again on submission.
- Add `policies: { stock: { enabled: ctx => ctx.canRead, progress: 'inventory' } }` for a shop with a `canRead` flag. Unknown policy keys fail registration. Rethrow permission failures in `onToolError`.
- By default Jev can directly select a screen read. For a restricted lookup use `policies: { stock: { lookup: { key: 'inventory' } } }`. The available primary supplies the description and activates the lookup. Related tools can declare `topic: 'inventory'`. Keep lookup-only companions disabled when their primary is disabled. Reference material with `routing: 'reference'` is excluded from the fallback, including on retries with incomplete classification. Give independent primary tools distinct keys. With multiple active groups Jev chooses one key or `other` in a single question. Each group retains its own data, instructions and companions.
- For a tagged transcript, enable `shareEvents: true` only when every tagged UI event is safe to send to all model reads. Only the event text and turn index are included. Custom reader metadata stays private by default.
- Set `instructions` and an optional shorter `readInstructions` once on the agent. A selected record inherits the full instructions plus `selection.instructions`. Per-turn overrides take precedence.
- By default, acknowledgements follow the same language instructions as other replies.
- Return a localized `acknowledgement` from `prepare` to answer a standalone thank-you without generation. The runtime reserves the `thanks` constraint and offers the same response after a lookup on follow-up turns.
- Supply `budget: { limitTokens, usedTokens }` on the assistant or return it from `prepare` for a known balance, or
  `budget: { store, scope, period, limitTokens }` for atomic reservations.
  The server supplies these values. The restaurant app
  uses one reservation for the entire turn.
- To inspect routing without inference, call `assistant.plan(validatedInput)`
  in a server test. It runs the application callback, including any database
  reads. It skips HTTP validation and rate limiting. Keep the plan private.

## Register a catalog once

Select the reads the host can share with MCP. Register their permissions
once, apply shared input guards, then format the same reads for the screen.
Keep screen-only tools such as `previousCount` in the screen map.

```ts
import { createAgentHandler } from '@agent-inside/core/ai-sdk';
import { createToolCatalog, formatReply, formatToolError } from '@agent-inside/core';
import { guardReads } from '@agent-inside/core/tools';
import { screenReply } from '@agent-inside/core/structured';
import { createMcpServer } from '@agent-inside/mcp';

const shared = guardReads(shopGuard, createToolCatalog({
  inventory: { tool: inventory, permissions: ['inventory.read'] },
}));
const agent = createAgentHandler({
  provider, schema, prepare,
  tools: {
    inventory: formatReply(shared.inventory, value =>
      screenReply(typeof value === 'string' ? value : value.sku + ' has ' + value.count + ' bottles left.')),
    previousCount,
  },
  policies: { previousCount: { enabled: ctx => !!ctx.previous } },
  onToolError: formatToolError<Services, Reply>({ inventory: ledgerError }),
});
const mcp = createMcpServer({ name: 'shop', version: '1', tools: shared, auth });
```

For a read returning `{ sku: 'red', count: 12 }`, MCP receives those two fields.
Chat displays “red has 12 bottles left.” The formatter runs without another
model call. Keep private fields out of the read result even if the chat
formatter ignores them.

For authenticated MCP use permissioned tools and supply the current grants
in the chat request's `prepare` result. Use `guardReads` for shared input checks.
Use `enabled` only for chat-only entries. Renderers, progress, routing and
`onToolError` apply to chat only. The MCP adapter receives the
original portable result after the same guard. Check that it is safe to share.

Pass a map of tool names to `formatToolError`. Each value is either a reply
function receiving `(error, context)` or a policy with `{ when, report, message }`.
Failures for tools without a handler propagate.
Only a synchronous `when(error)` returning true enables the fallback.
Core calls the optional `report(error, context)` once and formats
`message(context)` even if reporting fails. Let authorization failures
propagate. Avoid sending exception details to the model.

For deterministic source lists use `cards.render(ids, { values, message, plain })`.
Pass `plain: true` for a text-only client. Plain text follows source order. With cards, text is collected into the message and media retain their relative order. Both modes deduplicate IDs and record a textual summary. A custom `alternative` can
supply app-specific media descriptions without exposing the media URL.


## Draft from public sources

Use `createReplyCatalog(id, { links: 'sources' })` to restrict HTTP(S) references
in generated messages and free Text nodes to the exact Link URLs selected for
that answer. This also applies to `present_answer`. The default permits free text.
This policy applies to `draft`, `present` and `presentation`. It does not check
ordinary agent replies, original source text or host-provided alternatives.
A final period or comma may follow a link. Separate any following words with whitespace.
The host must validate the trusted source values, authorize the caller and
choose the links it wants to publish. This check covers plain text, not arbitrary
HTML or other rendering syntaxes.

```ts
const evidence = cards.draft(['address', 'booking'], {
  values,
  instructions: 'Write an invitation using the public address.',
  requiredText: [address],
  evidenceIds: ['name'],
});
```

Return the evidence from a chat read. A missing required phrase or disallowed
link restores the original rendering. Additional evidence IDs supply public
facts without adding attachments or authorizing more links. Image URLs and
map coordinates stay out of the drafting input. Only accepted text enters the
reply summary.

## Share reads without sharing the chat response

Wrap a portable read in `formatReply` for deterministic text or
`draftReply` for a reviewed model draft. Use `guardReads` from
`@agent-inside/core/tools` to validate a shared field on every path.
The guard receives the authenticated context. The operation receives only its own arguments.
Pass the resulting catalog to MCP. Use `formatReply` from `@agent-inside/core` to render its result in chat.

```ts
const shared = guardReads({
  fields: { shop: z.string() },
  check: ({ shop }, context: Shop) => shop === context.name ? undefined : 'Select this shop first.',
}, { stock });

const chat = {
  stock: formatReply(shared.stock, result =>
    screenReply(typeof result === 'string' ? result : String(result.quantity))),
};
```

A guard explanation goes directly to the chat reply. An allowed result goes through the formatter.
Use `screenReply` from `@agent-inside/core/structured` for a message with empty fields and no proposed action.
Use `stepSchema` with a `screenStep` schema to inherit the message length limit.
Declare permissions in `createToolCatalog` and authorize current access on each request.
Chat routing (`direct`, `reference`, or `model`) and `enabled` control discovery in chat only.
Return `context: null` to exclude scoped operations and drop checkpoint memory by default.
The supplied dialogue stays visible. Filter it by authorized scope before submission.

## Custom requests

The `@agent-inside/core/context/schema` entry provides `readTurn` for an
observation index and `choiceSelections(fields, { groups, items })` for bounded
one-based positions. Resolve them against the original authorized offers
with `resolveChoices`. Use `nextCalendarDay` from `@agent-inside/core/tools`
for a civil day increment. The application determines opening days.

Use `createAgent({ model, tools })` from the root entry for text and managed threads. For an
app with its own authorized transcript, register `schema` and `prepare` on
`createAgentHandler`. Core uses `screenReply` by default. Supply `reply` when your
response requires additional fields. This mode uses a structured
provider. It accepts a typed request object, and the host owns authorization
and history. Do not supply `auth`, server thread storage or durable execution
in this mode.

```ts
const turn = await agent.run({ message: 'How much stock is left?' });
if (turn instanceof Response) return turn;
if (turn.finishReason === 'completed') console.log(turn.output);
return turn.toResponse();
```

Validation, admission or the host can return a Response before inference.
For JSON or SSE delivery, use `agent.handle(request)`. Both paths validate the
same input and use the same authorized tools, budget and reviewed reply.
A request without controls needs no UI configuration.

## Optional controls

The second argument of `reply` carries validated proposals and clarification
choices. Preserve those fields if your app renders them. The callback also
formats plain text returned by a read, where the second argument is absent.

```ts
reply: (message, details) => ({ message, fields: [], action: null, ...details }),
```


Supply visible controls with unique nonnegative integer IDs, a `kind`
(`input`, `open`, `press` or `manual`) and model-safe labels. This adds
answer, clarification and blocker tools, plus `choose_control` and
`fill_form` when applicable. The model can propose a single action
or edits to distinct inputs. The UI confirms proposals and enforces
authorization on submission. The `screenStep()` schema from
`@agent-inside/core/context/schema` describes the reply shape.

`configure` may return an early HTTP Response. Pass only server-selected
options and authorized tools into the plan. The handler accepts the same
`stream`, `defer` and `errorStatus` delivery options as `assistant.handle`.

## Structured replies in the restaurant app

Use [the structured example](../../examples/typescript/structured.ts) with Zod 4 and a direct
transport. The structured entry loads no AI SDK and needs no Workers binding.

```ts
import { tool } from '@agent-inside/core';
import { createStructuredAgent } from '@agent-inside/core/structured';

const lookup = tool({
  kind: 'read',
  description: 'Look up stock by SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: async ({ sku }) => ({ sku, count: await readStock(sku) }),
});

const assistant = createStructuredAgent({
  provider,
  models,
  tools: { lookup },
  instructions: 'Check inventory using the requested SKU and report the exact count.',
});
const { reply, usage } = await assistant.ask('How many bottles of R12 are left?');
```

The read supplies evidence for the structured reply. Keep application-specific
formatting in the host when the UI needs a deterministic representation.

The restaurant app adds policies for its staff workflow.

- **Direct reads.** Set `directReads: { tools: authorizedReads }` for
  side-effect-free lookups. The runtime derives a single `read` question
  from names and descriptions and batches it with difficulty. A confident
  choice (default 0.8) takes priority over explicit routes. If review rejects
  it, the next model can choose again only within the read list. Uncertain
  choices fall through to the explicit routes and default tools. Reserve
  `other` for the fallback and omit a top-level `required` when using this option.
- **Selection.** `classification.questions` travels with the difficulty check.
  Set `classification.minimumConfidence` per question (for example
  `{ read: 0.8 }`) to ignore missing or low confidence for that decision.
  The first route matching all entries in `when` supplies its tools and optional
  required tool. It can override instructions, retry instructions and data.
  Missing or unknown decisions use the default tools. Only offer authorized tools
  in each set. The existing `prepare` API remains available for custom queries.
- **Dialogue.** `renderDialogue` from `/context` projects packed turns into messages
  and retains the original indices for evidence. Supply the complete dialogue
  including the current question, or omit it for a single question.
  Jev receives up to six preceding projected messages in `state.dialogue`.
  Use `classification.context.dialogue` to override this projection.
- **Progress.** `onProgress` reports interpretation and drafting. Built-in
  replies and tools marked `presentation: true` signal the answer stage
  on selection. Use `answerTools` for a custom list of names.
- **Budget.** Optional `budget.reserve(estimatedTokens)` runs before any model call.
  The estimate uses the largest initial route and `budget.maxOutputTokens`.
  Return `{ reply }` to decline or `{ settle }` to admit. The runtime calls
  `settle(usage)` once on success, cancellation or error. The host decides
  the account, quota, storage and denial response.

The [client](context.md#encrypted-history-with-cursor-pagination)
decrypts authorized messages independently of scrolling. It can load up to
two additional pages per question during catch-up. A missing prefix blocks
new checkpoints until restored. The restaurant app’s projection
uses model-safe text, keeps order evidence separately and skips general
memory when an event is selected. The checkpoint travels inside the next
encrypted reply. The server stores opaque envelopes.

## Using a custom HTTP transport

For XHR or another transport that owns authentication, pass your application payload schema to
`createReplyDecoder({ replySchema, onProgress })` from `@agent-inside/core/client`.
Use `isEventStream(contentType)` to choose the decoding path and `AgentClientError.fromResponse(status, body)` for HTTP failures. Use `await decoder.finish(jsonText)` for JSON. For SSE call `decoder.cumulative(textSoFar)` on progress and
`await decoder.finish()` at EOF. The client awaits Standard Schema validation, including async transformations. Client schemas need no JSON Schema converter. Read your validated result from `data` and the separately validated usage, budget and checkpoint from `meta`.
A transactional quota store can import `mergeOutcomes` and the `Outcomes` type from `@agent-inside/core/structured`.


## Ground an answer in the selected record

An app can require a read before the first model decision. Inside
`prepare(input)`, authorize the user and return the selection with the
private service context.

```ts
return {
  message: input.message,
  context: { invoices },
  selection: {
    kind: 'invoice',
    async load({ invoices }) {
      const row = await invoices.findVisible(input.id);
      return row && { invoice: { dueDate: row.dueDate, total: row.total } };
    },
  },
};
```

Core loads the record once per plan. A missing context or an undefined
result stops the request with HTTP 403. A loaded selection keeps the
authorized dialogue and drops broader memory by default. The classifier
receives the public kind as `selectedRecord`. Model input receives the
fields returned by `load`. Never return a raw database row or use the
selection kind as an authorization decision.

For optional reads, put public hints in `lookup.facts` on the primary tool
policy. Core merges them with request facts only for eligible tools.
Duplicate keys are rejected.

## Render read-only cards

Use the same catalog ID for the client and the server. The renderer is
available only when the request advertises that catalog under
`a2uiRendererCapabilities['1.0'].supportedCatalogIds`.

```ts
import { createReplyCatalog } from '@agent-inside/core/presentation';

const cards = createReplyCatalog('urn:example:inventory:1');
const presentation = cards.presentation<{ imageUrl: string }>({
  sources: { product: { component: 'Image', description: 'Published product photo' } },
  async read(ids, context) {
    const photo = {
      component: 'Image' as const,
      url: context.imageUrl,
      '@accessibility': { label: 'Product photo' },
    };
    return { values: new Map(ids.map(id => [id, photo])) };
  },
});
```

Pass `presentation` to the typed `createAgentHandler` configuration. Use
`cards.schema` to validate the optional reply surface on the client.
The model can arrange text, layout and known source IDs. Only the
application can supply media and links. Resolve public values using
the current user's access. A source may return text when an image is
unavailable. With null context the renderer can only compose text and
layout. The card history includes image labels and link URLs, so only
return links that may be stored.
