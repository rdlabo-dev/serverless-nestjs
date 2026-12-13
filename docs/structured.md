# Start a structured conversation

[Developer guide](../GUIDE.md)

Import `createResponseAssistant` and `defineTerminalTool` from `@agent-inside/core/structured` for typed replies and guarded handlers.

For requests with a fixed explanation, pass
`constraints: { waitlist: { description: 'Live waitlist position', reply: { message: 'Please contact the host.' } } }`.
Jev answers alongside the difficulty question. A known choice with confidence
of at least 0.9 can finish the turn. Ambiguous choices continue to generation.
Keep authorization and data validation in the tool. The object form of
`defineTerminalTool({ name, description, inputSchema, constraints: [checkScope], execute })`
calls each guard with validated arguments and server context. Returning a
reply stops execution. Returning `undefined` allows the next guard to run.

For client-owned history, `conversationContext({ history, context, source, isolated })`
separates recent dialogue from the summary checkpoint. Set `isolated` to
exclude the checkpoint when the caller selects a narrower scope. The host
must still authorize every message and observation supplied to the model.

For a lookup that requires verified data, group its tools once. Here
`stock` and `price` are authorized, side-effect-free structured tools.

```js
import { groundedTools, replyTools } from '@agent-inside/core/structured';

const routing = groundedTools({
  tools: [...replyTools().tools, stock, price],
  reads: [price],
  lookup: { tools: [stock] },
});
```

Spread `...routing` into the structured plan. Jev uses the first lookup
tool's description to identify the topic and its follow-ups. A matching
lookup offers the group and the clarification tool. A different task can
use the full catalog. Without a classification, only the group, the
clarification tool and direct reads are available. Use `fallbackReads: []`
inside `lookup` to exclude the direct reads from that fallback. Register
only safe reads in these lists. The host still enforces access on execution.

With a structured provider, omit `tools` to get reviewed answers,
clarifying questions and explanations of blocked requests. The runtime
classifies the request, chooses a model, validates the reply and asks
Jev to review it before returning it.

```ts
import { createResponseAssistant } from '@agent-inside/core/structured';

const assistant = createResponseAssistant({ provider, models, instructions });
return assistant.handle(request);
```

### Reply language and choices

Managed conversations, built-in text and screen replies, and drafts from
evidence ask the model to use the requested language or follow the user's
language by default. Keep any product-specific language rules in your
instructions. Your app supplies localized fixed text, including tool results
shown directly to users, and translates errors by code.

For a confirmation, the model calls `ask_user` with an explicit intent and
writes the choices in the same language as the question. For example, the
app receives this reply without registering any French vocabulary.

```json
{
  "message": "Continuer ? Oui ou Non ?",
  "clarification": "yes_no",
  "replyOptions": ["Oui", "Non"]
}
```

Render `replyOptions` in the supplied order. Core checks that two to four
distinct labels occur in the message, comparing Unicode canonical forms.
Missing, repeated or invalid choices leave the question open for free text.
Only an explicit `yes_no` with two valid labels keeps that hint. Other
questions return `none`, including when the model omits the hint.
The hint reflects the model's declared intent — always render the supplied
labels rather than fixed "Yes/No" text, since the model can declare it on
any two-option question. The hint describes presentation. It cannot grant
approval for an action.

### Connect reads and custom replies

Pass a list of `defineRead` tools to keep all three built-in replies.
For an SDK-free inventory lookup, declare the read in this entry point.
The runtime turns the lookup result into a reviewed message. It never
serializes the raw result as the HTTP reply.

```ts
import { createResponseAssistant, defineRead } from '@agent-inside/core/structured';
import { z } from 'zod';

const stock = defineRead('stock', 'Read stock', z.strictObject({ sku: z.string() }), ({ sku }) => inventory.count(sku));

const assistant = createResponseAssistant({ provider, models, tools: [stock], memory: conversation });
return assistant.handle(request);
```

The optional conversation store has the same `load` and `save` interface
as the managed assistant. The runtime keeps six recent messages, compacts
older turns and stores the checkpoint privately. It loads history before
estimating the structured reservation and skips saving denied turns. Use
a separate store per authorized conversation. For an encrypted transcript
owned by your client, supply the projected dialogue and memory instead.

For custom terminal results, `defineTerminalTool` handlers return your application's
response. This list stays closed, including an explicit empty list. Avoid
mixing these handlers with `defineRead` in a structured plan. Add built-in
replies to a terminal list explicitly when allowed.

```ts
import { createResponseAssistant, replyTools, ReplyTool } from '@agent-inside/core/structured';

const replies = replyTools({
  descriptions: { [ReplyTool.Answer]: 'Answer using verified inventory data.' },
});
const assistant = createResponseAssistant({
  provider,
  models,
  tools: [...replies.tools, lookupStock],
});
```

Use `replies.ask` alone for a route that must ask for missing details
before offering a lookup. Use `format` in `replyTools` to map a validated
`TextReply` into your application's reply shape. The exported `ReplyTool`
value and type cover `Answer` (`answer_question`), `Ask` (`ask_user`)
and `Blocker` (`explain_blocker`). Custom tool names remain open.
