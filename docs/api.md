# Agent API

[Quick start](../README.md#try-it-offline) · [Server example](http.md#share-one-agent) · [Developer guide](../GUIDE.md)

## Create an agent

Call `createAgent({ provider, tools, storage })` once for each configuration.
A [provider](providers.md) connects the answer models and Jev. Map each operation
name to a [tool](conversations.md#actions-and-existing-tools). Omit `storage`
for local use. On a server, share the agent and bind the current caller on each run.

| Method                                  | Returns         | When to use it                                      |
| --------------------------------------- | --------------- | --------------------------------------------------- |
| `agent.run(message, options?)`          | `Promise<Turn>` | Start a chat or supply a saved ID                   |
| `agent.runStreamed(message, options?)`  | `StreamedTurn`  | Observe live progress and await the final result    |
| `agent.startThread({ scope }?)`         | `Thread`        | Keep a handle with a new `id`                       |
| `agent.resumeThread(id, { scope }?)`    | `Thread`        | Bind a saved ID and check ownership on the next run |
| `thread.run(message, options?)`         | `Promise<Turn>` | Continue with the handle's owner and ID             |
| `thread.runStreamed(message, options?)` | `StreamedTurn`  | Continue with progress events                       |

## Run options

Send one nonempty string. The runtime restores history. TypeScript infers
the tool names and required service context from the registered tools.
A thread handle accepts only its owner scope. Supply permissions, services and
cancellation on every run. Passing these to the constructor or putting a budget
on the thread handle throws before any model or tool is called.

| Option         | Default                                    | Meaning                                                                                                          |
| -------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `threadId`     | New UUID                                   | Agent only. Save the completed turn's ID per chat.                                                               |
| `scope`        | Local, unscoped                            | Agent or thread factory only. Ordered nonempty strings from authentication, e.g. `[tenantId, userId]`.           |
| `context`      | No services                                | Private object passed to tool handlers. Required for tools typed with a required context.                        |
| `allowedTools` | All tools                                  | Explicit list of registered names. Pass `[]` to deny every app tool. Explicit `undefined` is invalid.            |
| `budget`       | Startup budget, otherwise no account limit | Supply a token allowance at startup or per run. Use `{ limitTokens, usedTokens, accountId }` to share a balance. |
| `signal`       | No cancellation                            | Pass an `AbortSignal` from the request or an abort controller.                                                   |

The [budget](usage.md) can also specify `maxTurnTokens`, a transactional
`store`, [`holdTtlMs`](usage.md#abandoned-reservations), or `monthlyTokens` instead of `limitTokens`. Without an account ID
a per-run allowance follows the owner scope. A startup allowance covers
the entire agent. Changing a conversation ID never resets an account.

Never spread user JSON into run options. Derive permissions on the server
and enforce access inside each tool. See [permission changes](http.md#per-user-tool-permissions).

## Turn

Use `turn.finishReason` to narrow `Turn<TOutput = string>`.
The text agent returns a string on success. For application-specific terminal
objects see [structured replies](structured.md).

| Field          | Contract                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| `text`         | Accepted answer or English failure message                                                              |
| `output`       | Same as text on success, undefined on failure                                                           |
| `threadId`     | ID attempted by this run. A failed first turn creates no saved conversation.                            |
| `usage`        | This run's `totalTokens`, `cost` in USD or null if unknown, and per-inference `calls`                   |
| `budget`       | Optional post-settlement `limitTokens`, `usedTokens` and `remainingTokens`                              |
| `trace`        | Server-side routing decisions, calls, reviews and tool activity                                         |
| `errorCode`    | Machine-readable code on a failed turn. [Translate it in your app](http.md#translate-assistant-errors). |
| `toResponse()` | Fetch Response with the [client fields](http.md#share-one-agent) or an HTTP error                       |

## Completion and recovery

| FinishReason   | Value             | What to do                                                                    |
| -------------- | ----------------- | ----------------------------------------------------------------------------- |
| Completed      | `completed`       | Display the answer and retain the ID                                          |
| MaxSteps       | `max_steps`       | Ask for clarification or review the step limit                                |
| BudgetExceeded | `budget_exceeded` | Check remaining funds before another attempt                                  |
| Cancelled      | `cancelled`       | Stop displaying progress and account for work already done                    |
| Error          | `error`           | Check `errorCode`, e.g. `thread_not_found`, `unavailable` or `internal_error` |

Only a completed run reports a successful history save. A tool may already
have written to your service before cancellation, a failed save or an error.
Check its receipt before retrying. Use idempotency keys for writes.
A rejected reservation may have no balance. A settlement failure retains
observed usage but cannot confirm a balance. Reconcile it with your store.

Invalid configuration, malformed IDs, unknown tool names and malformed
reservation grants can throw. Handle these integration errors separately
from a failed Turn. A well-formed ID under the wrong scope returns
`thread_not_found`. Never retry that request under an unscoped ID.

## Streaming

```js
const { events, result } = agent.runStreamed(message, options);
for await (const event of events) {
  if (event.type === 'stage.started') console.log(event.stage);
  if (event.type === 'tool.started') console.log(event.name);
}
const turn = await result;
return turn.toResponse();
```

Execution starts immediately. Consuming `events` is optional. A valid run emits
`turn.started`, progress and finally `turn.completed` with the same Turn as
`result`. Inspect its finish reason even on completion. If execution rejects,
the iterator and result both report the failure. Pass a signal to cancel.
These are progress events, without token deltas. The example returns JSON
after completion. For HTTP SSE use the [structured endpoint](http.md#return-an-http-response).
Never forward the full final event to the browser because it includes server diagnostics.
