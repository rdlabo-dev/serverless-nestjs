# Use a custom request and propose screen actions

[Developer guide](../GUIDE.md)

Use this path when the app needs validated proposals for visible controls.
Core proposes a control or fields. The app owns the page, visibility,
permissions, localization, confirmation and submission. Plain conversation
and structured text replies require no screen configuration.

Start with the [inventory screen](../examples/screen.mjs) to reuse a permissioned MCP read.
Use the [shared checks example](tools.md#define-tools-that-share-a-scope) with `assistant.handle(request)`. The `prepare` callback runs after input validation and rate limiting. It can return an immediate `Response`. Build its result from trusted settings and never spread the request into it.

- `prepare` returns a private `context` for tools. Returning `context: null` disables the entire registered tool map. To offer read-only renderers even without a selected record, return a separate read tool map from `presentation(input, context)`. These tools run outside the shared guard and receive no private context automatically. Use only authorized data in their closures. Portable reads can report display-safe progress with `await progress?.('inventory')` inside `execute(args, { context, progress })`.
- `facts` contains public routing hints. Set `selected: true` for an existing subject even on the first turn. The runtime does not infer selection from field names.
- When supplying `history`, include the latest user message at the end of the authorized dialogue. Only role and content reach the classifier, model and SDK tools. Without history, SDK tools receive the current question. Use `isolated: true` to exclude memory from a broader conversation. The runtime uses validated controls, memory and observation IDs when present. Authorize proposals again on submission.
- Add `policies: { stock: { enabled: ctx => ctx.canRead, progress: 'inventory' } }` for a shop with a `canRead` flag. Unknown policy keys fail registration. Rethrow permission failures in `onToolError`.
- By default Jev can directly select a screen read. For a restricted lookup use `policies: { stock: { lookup: { key: 'inventory' } } }`. The available primary supplies the description and activates the lookup. Related tools can declare `topic: 'inventory'`. Keep lookup-only companions disabled when their primary is disabled. Reference material with `read: 'reference'` is excluded from the fallback, including on retries with incomplete classification. Give independent primary tools distinct keys. With multiple active groups Jev chooses one key or `other` in a single question. Each group retains its own data, instructions and companions.
- Return a localized `acknowledgement` from `prepare` to answer a standalone thank-you without generation. The runtime reserves the `thanks` constraint and offers the same response after a lookup on follow-up turns.
- Supply `budget: { limitTokens, usedTokens }` on the assistant or return it from `prepare` for a known balance, or
  `budget: { store, scope, period, limitTokens }` for atomic reservations.
  The server supplies these values. The restaurant app
  uses one reservation for the entire turn.
- To inspect routing without inference, call `assistant.plan(validatedInput)`
  in a server test. It runs the application callback, including any database
  reads. It skips HTTP validation and rate limiting. Keep the plan private.

### Lower-level request plans

For an SDK-free screen endpoint use `createScreenHandler` from `@agent-inside/core/screen`. For apps with their own request schema, `handleAssistant` validates the
body, checks provider availability and applies an optional `allow` callback
before resolving the plan. Keep authentication and body limits on the route.
For a separate configuration function, annotate its return as
`Promise<RequestPlan<MyReply> | Response>` from `@agent-inside/core/structured`.
Return a plan for inference or a ready HTTP response for an immediate reply.
Use `TextRequestPlan` for plain text with optional evidence reads.

```ts
import { screenPlan } from '@agent-inside/core/screen';
import { defineTerminalTool } from '@agent-inside/core/structured';
import { handleAssistant } from '@agent-inside/core/experimental/structured';
import { z } from 'zod';

return handleAssistant(request, {
  provider,
  schema: z.object({ question: z.string().trim().min(1) }),
  async configure({ question }) {
    const controls = await visibleControlsFor(user);
    const stock = defineTerminalTool(
      'stock',
      'Current count by SKU',
      z.strictObject({ sku: z.string() }),
      async ({ sku }) => ({
        message: String(await inventory.count(user, sku)),
        fields: [],
        action: null,
      }),
    );
    return { message: question, models, ...screenPlan({ controls, reads: [stock] }) };
  },
});
```

Register each authorized lookup once in `reads`. Jev sees its description
and can select it directly. Use `tools` for additional general-purpose
tools. For a restricted topic, add `lookup: { tools: [countOrders] }`.
The group also includes the clarification tool. A read can opt into that
group with `{ tool: preparation, related: true }`. When classification
fails, the group and direct reads stay available. To exclude a read from
that fallback use `{ tool: guide, fallback: false }`. Read-specific
`instructions` override `readInstructions` for a direct selection.
See the [screen plan tests](../packages/core/src/screen/plan.spec.ts) for the full path.

Supply visible controls with unique nonnegative integer IDs, a `kind`
(`input`, `open`, `press` or `manual`) and model-safe labels. This adds
answer, clarification and blocker tools, plus `ScreenTool.Choose` and
`ScreenTool.Fill` when applicable. The model can propose a single action
or edits to distinct inputs. The UI confirms proposals and enforces
authorization on submission. The `screenStep()` schema from
`@agent-inside/core/context/schema` describes the reply shape.

`configure` may return an early HTTP Response. Pass only server-selected
options and authorized tools into the plan. The handler accepts the same
`stream`, `defer` and `errorStatus` delivery options as `assistant.handle`.

## Structured replies in the restaurant app

Use [the structured example](../examples/structured.ts) with Zod 4 and a direct
transport. The structured entry loads no AI SDK and needs no Workers binding.

```ts
const stock = defineTerminalTool(
  'lookup',
  'Look up stock by SKU.',
  z.strictObject({ sku: z.string() }),
  async ({ sku }, { answer }: AnswerStep) => {
    const count = await readStock(sku);
    return (await answer('Report the exact count.', { sku, count })) ?? String(count);
  },
);

const assistant = createStructuredAssistant<string>({
  models,
  jev,
  transport,
  tools: [stock],
  instructions: 'Check inventory using the requested SKU.',
  unavailable: () => 'Inventory is offline.',
  exhausted: () => 'Which SKU should I check?',
});
const { reply, usage } = await assistant.ask('How many bottles of R12 are left?');
```

A structured tool can return a typed result directly. To preserve an
application-specific fallback, return `fromEvidence(facts, { instructions,
fallback, format })`. Only the facts go into the draft prompt alongside
the dialogue and instructions. The optional `format(message)` maps an
accepted draft to your UI. Returning undefined from the formatter selects
the fallback. The lower-level `answer(instructions, facts)` remains available.
The runtime creates the draft schema, parses the message and checks it with Jev.
A rejected draft reuses the same evidence. If drafting fails, the tool can
return a deterministic fallback. Returning undefined after drafting ends the
turn with `exhausted()` and prevents replaying the read.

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
Use `isEventStream(contentType)` to choose the decoding path and `AgentClientError.fromResponse(status, body)` for HTTP failures. Use `decoder.finish(jsonText)` for JSON. For SSE call `decoder.cumulative(textSoFar)` on progress and
`decoder.finish()` at EOF. Both validate usage, budget and checkpoint separately from your schema.
A transactional quota store can import `mergeOutcomes` and the `Outcomes` type from `@agent-inside/core/structured`.
