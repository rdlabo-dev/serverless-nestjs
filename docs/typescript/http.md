# HTTP

Let staff check stock from your app. Bind every request to the restaurant
the caller can access.

## Serve an existing agent

`handleAgent` works with a custom provider using Core alone. The same route
accepts agents registered through `@agent-inside/core/ai-sdk`. For example,
serve a single question after authenticating the caller and limiting body size.

```js
import { handleAgent } from '@agent-inside/core/http';

export function post(request, agent) {
  return handleAgent(request, (input, signal) =>
    agent.run(input, { signal, threadId: null }));
}
```

Send a JSON POST with `{ "message": "How many bottles?" }`. The handler also
accepts multipart attachments sent by `createAgentClient`. Verify file contents
and MIME types before passing binary input to the agent. Extra body fields
are rejected. If the app needs its own fields, use `readAgentRequest(request)`
from the same entry and validate its `context` before use. Keep permissions,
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
import { createAgent } from '@agent-inside/core/ai-sdk';
import { handleAgent } from '@agent-inside/core/http';
import { tool, ToolKind, type ToolContext, type AgentStorage } from '@agent-inside/core';
import { openRouter } from '@agent-inside/core/openrouter';
import { z } from 'zod';

type Services = { inventory: { count(sku: string): Promise<number> } };
const stock = tool({
  kind: ToolKind.Read,
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
  execute: async ({ sku }, { context }: ToolContext<Services>) => ({ sku, count: await context.inventory.count(sku) }),
});

// Server startup
declare const key: string, storage: AgentStorage;
const agent = createAgent({ provider: openRouter(key), tools: { stock }, storage });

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
  return handleAgent(request, async (input, signal) => {
    const turn = await agent.run(input, {
      signal,
      scope: [tenantId, userId],
      threadId,
      allowedTools: canReadStock ? ['stock'] : [],
      context,
      budget: { limitTokens, usedTokens },
    });
    if (turn.finishReason === 'completed' || turn.finishReason === 'interrupted') session.threadId = turn.threadId;
    if (turn.errorCode === 'thread_not_found' && session.threadId === threadId) delete session.threadId;
    return turn;
  });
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
Completed text replies include `data.text`, `data.finishReason`, `meta.threadId`,
`meta.usage.totalTokens` and an optional `meta.budget`. Conversations also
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
import { tool, type ToolContext } from '@agent-inside/core';
import { z } from 'zod';

type Services = { inventory: { count(sku: string): Promise<number> } };
const stock = tool({
  kind: 'read',
  description: 'Read the current bottle count for a SKU.',
  inputSchema: z.strictObject({ sku: z.string() }),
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
after building. A signed-in user first receives an immediate shop selection
prompt with zero tokens. After selecting a shop, the same schema client
receives a confirmation. Only an explicit approval on the scoped thread
reserves a bottle. The scripted example uses a temporary local directory.
For multiple servers, use a shared store with an exclusive lock and enforce
the idempotency key at the write boundary.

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

Only SSE endpoints send progress to the browser. [Agent progress](api.md#streaming)
is available to the caller on the server.

The client handles JSON, streaming UTF-8 events, cancellation via `signal`
and server error codes on `AgentClientError`. For an encrypted timeline,
`history.prepare(message, context)` can return `{ body, transcript }`. The client
advances the transcript only after a complete reply. For transports that
already provide authentication, use `createReplyDecoder` with the existing HTTP client.

## Return an HTTP response

For a typed terminal tool, use the same `createStructuredAgent`, `ask` and
`handle` API. Import from `@agent-inside/core/structured` to omit the AI SDK
entirely. Use
`provider: { jev, transport }` or [workersProvider](providers/cloudflare.md#direct-binding)
for structured replies.

```ts
import { createStructuredAgent } from '@agent-inside/core/structured';

const assistant = createStructuredAgent<{ message: string }>({ provider, models, tools, instructions });
return assistant.handle(request, {
  stream: true,
  defer: (work) => ctx.waitUntil(work),
});
```

The default POST body is `{ message }`. When a host already parsed and
validated a custom request, pass `{ message: validatedText }` to `handle`.
The request signal propagates through the whole turn. For programmatic
calls, `ask(question, signal?)` returns `{ reply, checkpoint, usage }`.
The reply may be a Response for a denial or a failure. The lower-level
`structuredResponse(question, plan, delivery)` remains available.

Structured `assistant.handle` and `handleAssistant` select SSE when the
request explicitly prefers `text/event-stream`. Otherwise they return JSON.
An explicit `stream` option overrides negotiation. The lower-level
`structuredResponse` uses that option directly. The stream emits `progress`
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
`AgentErrorCode` from `@agent-inside/core/errors` in the client to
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
