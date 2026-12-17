# HTTP

Let staff check stock from your app. Bind every request to the restaurant
the caller can access.

## Serve an existing agent

After authentication and request size checks, pass the Fetch request to
your existing agent. Both Core and AI SDK agents support these methods.

```js
// Send progress and a final reply for a single question.
export function POST(request) {
  return agent.runStreamed(request, { threadId: null }).toResponse();
}
```

For JSON, use `return (await agent.run(request, options)).toResponse()`.
The method selects the format regardless of `Accept`. A stream opens on
the first public progress event. An earlier refusal keeps its HTTP status
and JSON body. After opening, the stream ends with one `reply` or `error`
unless the client disconnects. Cancelling the response body signals the
active run. Both methods also honor `request.signal` and any caller signal.

Requests on the same thread wait in submission order, including while
the first POST body is being read. Cancelling a queued POST returns HTTP
499 without reading its body or advancing the queue. Set a body read
timeout on your server to bound how long the first request can wait.

Migrating from `handleAgent`? Remove its import and callback. Pass the
request as the first argument and keep server-owned settings in the second.
If the callback updated a session, keep that update after the turn completes.

Send a JSON POST with `{ "message": "How many bottles?" }`. The handler also
accepts multipart attachments sent by `createAgentClient`. Verify file contents
and MIME types before passing binary input to the agent. Extra body fields
are rejected. If the app needs its own fields, use `readAgentRequest(request)`
from `@agent-inside/core` and validate its `context` before use. Keep permissions,
scope, budget and thread ownership under server control.

## Share one agent

Serialize requests for the same chat before reading the session’s thread ID,
including the first request. Keep the thread store and usage ledger durable
when multiple workers serve the same user.

At startup, register the tools, model provider, instructions, compaction
settings and storage adapters. Create one instance per server or worker
with a common configuration. At request time, authenticate the user and
resolve their permissions before passing a private context to `run`.

```ts
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool, ToolKind, type ToolContext, type AgentStorage } from '@agent-inside/core';
import { openRouter } from '@agent-inside/core/openrouter';
import { z } from 'zod';

type Services = { inventory: { count(sku: string): Promise<number> } };
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  outputSchema: z.object({ sku: z.string(), count: z.number().int() }),
  execute: async ({ sku }, { context }: ToolContext<Services>) => ({ sku, count: await context.inventory.count(sku) }),
});

// Server startup
declare const key: string, storage: AgentStorage;
const agent = createAgent({ model: aiSdk(openRouter(key)), tools: { stock }, storage });

// Called for each authenticated POST
type Session = { canReadStock: boolean; tenantId: string; userId: string; threadId?: string };
export async function handle(
  request: Request,
  session: Session,
  context: Services,
  limitTokens: number,
  usedTokens: number,
) {
  const { tenantId, userId, threadId, canReadStock } = session;
  const turn = await agent.run(request, {
    scope: [tenantId, userId],
    threadId,
    allowedTools: canReadStock ? ['stock'] : [],
    context,
    budget: { limitTokens, usedTokens },
  });
  if (turn.finishReason === 'completed' || turn.finishReason === 'interrupted') session.threadId = turn.threadId;
  if (turn.errorCode === 'thread_not_found' && session.threadId === threadId) delete session.threadId;
  return turn.toResponse();
}
```

For a single question without conversation storage, pass `threadId: null` and
skip the session update. Authorization, limits and accounting still apply.
Approval and recovery require a conversation.

Both `preview` and
`execute` receive the current `context` and `abortSignal`. Never put secrets
in tool results. Recheck access on every request and start a new scope when
the user loses access to prior history. Keep one session entry per chat.

Wrap the handler above in a session lock. The linked route example queues turns sharing one session object in one process. Across workers, lock the shared session from reading the chat ID through saving it, including the first request. A thread lock alone cannot protect allocation of a new ID. See the [route example](../../examples/typescript/server.mjs).

For streaming, return `run.toResponse()` as soon as the first progress event
is ready. Keep the session lock until `run.result` settles and session updates
finish, including on cancellation. An HTTP 200 only means the stream opened.
Use the final turn to save the thread ID. The browser receives it in
`meta.threadId` on the terminal reply.

Completed text replies include `data.text`, `data.finishReason`, `meta.threadId`,
`meta.usage.totalTokens` and an optional `meta.budget`. JSON conversation responses also
return `X-Thread-Id`. An approval prompt carries `data.text` and `meta.interrupt`. Keep traces and service context private.

## Per-user tool permissions

For the [shared authorization policy](../../sdk/typescript/auth/README.md), supply a verified
`principal` instead of manual context, scope or tool names. The server resolves
permissions after acquiring the thread lock. It partitions stored history by
principal, access version, permissions and available tools. Use a new access
version after revoking and restoring membership. The lock key is stable across
versions. A per-run budget defaults to the same tenant and user across scopes.

With your own `AgentAuth`, use a stable owner key such as
`scope: [user.id]`. This also identifies the default billing account. Supply
`billingScope` only when a different account should pay. Return the current
`accessVersion` and `credentialVersion` from `authorize` on every request.
Change the credential version when the identity is revoked and reissued,
even if the permissions are identical.

The following examples use manual authorization.


Pass `allowedTools` from server-side authorization. TypeScript infers the
names from the tools map. Define lists once per role if useful. The runtime
takes a snapshot before awaiting I/O and reuses the registered handlers.

| Request option            | Available operations                                               |
| ------------------------- | ------------------------------------------------------------------ |
| Omitted                   | All registered tools. Use only for a catalog everyone can access.  |
| `allowedTools: ['stock']` | Only the stock tool                                                |
| `allowedTools: []`        | No application tools. The model can still answer or ask questions. |

Unknown names and explicitly passing `undefined` throw before inference.
Never spread request JSON into these options. Keep the same authorization
checks on the underlying service, including record access and approval for
writes. Revoking access mid-turn requires the service to enforce that change.

An explicit list partitions history by the set of names, ignoring duplicates
and order. Omission and an explicit list use separate partitions. Changing
the set prevents access to earlier messages, observations and summaries.
Start a fresh chat after a permission change. To invalidate history when
the same tools expose different records, include a permission version in
`scope` and set a stable `budget.accountId` to keep the same billing account.
Old records remain subject to your storage retention policy.

When access changes, clear the chat ID and hide the previous transcript.
If the server detects a mismatch first, return the 404, clear that session's
stale ID and let the user start a new chat with their next message. Never
replay a possible write automatically. Keep the same billing account.

## Pass private context to a read

```ts
import { ToolKind, tool, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';

type Services = { inventory: { count(sku: string): Promise<number> } };
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  outputSchema: z.number().int(),
  execute: ({ sku }, { context }: ToolContext<Services>) => context.inventory.count(sku),
});
```

Bind `context.inventory` to the store the signed-in user may access on this
request. Only `sku` comes from the model. If the user switches stores,
resolve access again and start a conversation scoped to the new store.
A thread ID alone grants no access.

The inventory service stays on the server. The count it returns can reach
the model and reviewer, so return only the fields needed for the answer.

## Store a managed conversation

Configure `storage.conversations` once and keep one thread ID per chat.
See [thread storage](conversations.md#continue-a-thread) for concurrency and isolation.

## Browser client

Run [the approval example](../../examples/typescript/approval.mjs) with `node examples/typescript/approval.mjs`
after building. A signed-in user first receives an immediate booking selection
prompt with zero tokens. After selecting a booking, the same schema client
receives a confirmation. Only an explicit approval on the scoped thread
changes the party size. See the [production checks](examples.md#take-the-booking-example-to-production).

```ts
import { createAgentClient } from '@agent-inside/core/client';

const chat = createAgentClient({ endpoint: '/assistant' });
const reply = await chat.send('How many bottles?');
if (reply.finishReason === 'completed') console.log(reply.data.text);
else console.log(reply.interrupt.summary);
console.log(reply.meta.usage.totalTokens, reply.meta.budget?.remainingTokens);
```

Every successful JSON response and terminal SSE `reply` carries an
`AgentResponse<T>` envelope. The client validates this wire format and returns
a `ClientResult<T>`. Both text and schema clients expose `meta` for accounting
and thread identity. Check `finishReason` before reading business data.

- `completed` exposes `data`. A Standard Schema can validate an array, a scalar,
  or an object with its own `budget` field.
- `interrupted` exposes `interrupt` and a non-null `meta.threadId`. Show the
  summary and submit the decision through your authenticated resume endpoint.
  This path skips business validation and leaves the local transcript unchanged.

Malformed replies throw `AgentClientError` with status 502.

```json
{"data":{"budget":15000},"meta":{"threadId":null,"usage":{"totalTokens":42}}}
```

See [sending attachments](client-input.md) for multipart input.

```ts
import { z } from 'zod';

const screen = createAgentClient({
  endpoint: '/screen',
  replySchema: z.object({ message: z.string() }),
});
const result = await screen.send('Stock?');
if (result.finishReason === 'interrupted') {
  console.log(result.interrupt.summary);
} else {
  console.log(result.data.message, result.meta.usage.totalTokens);
}
```

Pass `{ onProgress: setProgress }` to `send` to display the current stage
from a streaming route. The full [event stream](api.md#streaming) stays
on the server.

The client handles JSON, streaming UTF-8 events, cancellation via `signal`
and server error codes on `AgentClientError`. For an encrypted timeline,
`history.prepare(message, context)` can return `{ body, transcript }`. The client
advances the transcript only after a complete reply. For transports that
already provide authentication, use `createReplyDecoder` with the existing HTTP client.

## Return an HTTP response

For a standard conversation, `agent.handle(request, { context })` negotiates
JSON or SSE. Supply the same trusted scope or principal as for `run`. Use
`run` and an explicit output projection for typed data.

For custom reply choices and delivery hooks, use a direct model and `replies`.

```ts
import { createAgent } from '@agent-inside/core';

const assistant = createAgent({ model: provider, models, tools, instructions, replies: {} });
return assistant.handle(request, {
  stream: true,
  defer: (work) => ctx.waitUntil(work),
});
```

The default POST body is `{ message }`. When a host already parsed and
validated a custom request, pass `{ message: validatedText }` to `handle`.
The request signal propagates through the whole turn. For programmatic
calls, `ask(question, signal?)` returns `{ reply, checkpoint, usage }`.
The reply may be a Response for a denial or a failure.

`assistant.handle` selects SSE when the request explicitly prefers
`text/event-stream`. Otherwise it returns JSON. An explicit `stream`
option overrides negotiation. The stream emits `progress`
followed by `reply` or `error`. Each `progress` event carries a JSON object with
a string `stage` and an optional string `detail`, for example
`{"stage":"interpret"}`. Custom SSE clients should decode JSON even when
there is no detail. Upgrade the server first. The new client requires JSON
and rejects plain-text progress from older servers. A refusal before progress
keeps its HTTP status and JSON body.

### Translate assistant errors

For `agent.run()`, check `turn.finishReason` before displaying `turn.text`. On failure the returned conversation stays at its prior
state and usage includes work already performed. The HTTP handler returns
the corresponding error response and skips the session save. A missing
review is `unavailable`. A rejected proposal that exhausts its attempts
is `exhausted`.

Default errors provide a stable `code` and an English `message`. Import
`AgentErrorCode` from `@agent-inside/core` in the client to
translate them. For example, HTTP 429 can mean `BudgetBusy` (pending
reservations), `BudgetExceeded` (no allowance), or `RateLimited` (request
frequency). The application knows when its allowance resets.

```json
{ "code": "budget_exceeded", "message": "The token budget has been exhausted." }
```

After progress, the SSE `error` event carries a JSON object with an
additional numeric `status`. This replaces the earlier status-only event.
Custom response bodies and thrown diagnostics are never copied to the
stream. The default for exhausted attempts is 422 (`Exhausted`), model
unavailability is 503 (`Unavailable`), and cancellation is 499 (`Cancelled`).
These codes cover runtime failures. Authentication and body limits remain
with the host.
