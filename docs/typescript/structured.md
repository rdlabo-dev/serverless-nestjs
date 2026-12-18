# Start a structured conversation
When using `createAgent({ model, replies: {}, tools })`, the host owns access.
Changing `context` narrows the current tools but keeps earlier observations.
Start a new `agent.thread({ scope: [tenant, user, accessVersion] })` when
access changes. Never share fixed memory across these scopes.
For injection, use `typeof agent` or `ReturnType<typeof buildAgent>` on your
own factory. `AgentOptions` and `AgentOf` describe ordinary conversations.


For a typed list of booking times, pass [`output` to `run`](invocation.md#get-a-typed-result).
Use `replies` with a direct model when the app also controls how the agent asks
for missing details, routes a read or ends the turn. Put these options inside
`replies`. Keep `model`, `models`, `instructions` and `tools` at the top level.
Pass private services in `{ context }` on each call, including thread turns.

Authorize tools in your host before building the plan. Structured plans and custom request schemas reject agent-level `auth` settings. With a custom request,
return the current context from `prepare` so each read can evaluate `enabled`.

Use `agent.thread({ scope })` to start a scoped conversation and
`agent.thread({ scope, id })` to resume one. Derive the scope on the server.
Reserve `startThread()` and `resumeThread(id)` for a store already isolated
by the host. These shortcuts reject additional arguments.

The returned handle is a `StructuredThread`. Its
`run()` returns a `StructuredTurn` with a typed `reply` and display `text`.
`runStreamed()` emits `StructuredTurnEvent` values. Handle rejected runs
with `StructuredThreadError`. The `usage` on `run()`, thread results and
metered errors uses the same `Usage` type as `agent.run()`. Import it from
`@agent-inside/core`. An incomplete total is `null`. Input and output counts
are independent. Detailed calls and entries stay on the server.

For requests with a fixed explanation, pass
`constraints: { waitlist: { description: 'Live waitlist position', reply: { message: 'Please contact the host.' } } }`.
Jev answers alongside the difficulty question. A known choice with confidence
of at least 0.9 can finish the turn. Ambiguous choices continue to generation.
Keep authorization and data validation in the tool.

Use a named map of portable tools for reviewed text answers. Only include
operations authorized for this request. The structured plan rejects tools
that require an owner-scoped catalog or a parent agent. A read contributes
model-visible evidence. A proposal or action finishes with a public receipt.
The runtime checks approval before dispatch and keeps raw action results
out of the response and conversation history.

For client-owned history, `conversationContext({ history, context, source, isolated })`
separates recent dialogue from the summary checkpoint. Set `isolated` to
exclude the checkpoint when the caller selects a narrower scope. The host
must still authorize every message and observation supplied to the model.

With a structured provider, omit `tools` to get reviewed answers,
clarifying questions and explanations of blocked requests. The runtime
classifies the request, chooses a model, validates the reply and asks
Jev to review it before returning it.

```ts
import { createAgent } from '@agent-inside/core';

const assistant = createAgent({ model: provider, models, instructions, replies: {} });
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

Pass a nonempty map of portable tools to keep all three built-in replies.
For an SDK-free inventory lookup, declare the read in this entry point.
The runtime turns the lookup result into a reviewed message. It never
serializes the raw result as the HTTP reply.

```ts
import { ToolKind, tool } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { z } from 'zod';

const stock = tool({
  kind: ToolKind.Read, description: 'Read stock',
  inputSchema: z.strictObject({ sku: z.string() }),
  outputSchema: z.number().int(),
  execute: ({ sku }) => inventory.count(sku),
});

const assistant = createAgent({ model: provider, models, tools: { stock }, replies: { memory: conversation } });
return assistant.handle(request);
```

The optional conversation store has the same `load` and `save` interface
as the managed assistant. The runtime keeps six recent messages, compacts
older turns and stores the checkpoint privately. It loads history before
estimating the structured reservation and skips saving denied turns. Use
a separate store per authorized conversation. For an encrypted transcript
owned by your client, supply the projected dialogue and memory instead.

To customize the built-in replies, supply an explicit list of reply tools.
This list stays closed, including an explicit empty list.

```ts
import { createAgent } from '@agent-inside/core';
import { replyTools, ReplyTool } from '@agent-inside/core/structured';

const replies = replyTools({
  descriptions: { [ReplyTool.Answer]: 'Answer using verified inventory data.' },
});
const assistant = createAgent({
  model: provider,
  models,
  replies: {},
  tools: replies.tools,
});
```

Use `replies.ask` alone for a route that must ask for missing details
before offering a lookup. Use `format` in `replyTools` to map a validated
`TextReply` into your application's reply shape. The exported `ReplyTool`
value and type cover `Answer` (`answer_question`), `Ask` (`ask_user`)
and `Blocker` (`explain_blocker`). Custom tool names remain open.
