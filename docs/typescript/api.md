# Agent API

Use the [first conversation](README.md#ask-about-a-table) for a runnable example.
Here you can look up how to register tools, run a turn and read its result.

## Register once

Import `createAgent` from `@agent-inside/core` for direct connections,
including [Chat Completions](providers/chat-completions.md), custom transports
and Workers AI. The root also exports the `AgentOptions`, `AuthenticatedAgentOptions`
and `Provider` types. Use `@agent-inside/core/ai-sdk` for AI SDK models,
including the SDK-based OpenRouter and Vercel presets.
Both factories use the same registration checks and run contracts.

For a concrete configuration, use `type InventoryAgent = AgentOf<typeof options>`
from `@agent-inside/core` for dependency injection. Use `satisfies` to
check configuration literals without widening tool names or execution flags.
`AgentInput` accepts text or [ordered content parts](client-input.md). Each call starts a run. A thread binds runs to
one owner and conversation. A `RunResult` reports the outcome of a run.

A run is one invocation, including a one-off call or a delegated operation.
A turn is the question and answer stored together in conversation history.
`StreamedRun` exposes `RunEvent` values. Read the final `event.result` or
await `stream.result`. Server-side `AgentEvent` observers receive status
and accounting only. The screen handler receives a separate `RequestContext`
with permissions and services scoped to the current HTTP request.

Declare services where a tool uses them. For example, annotate its handler as
`execute: ({ sku }, { context }: ToolContext<Inventory>) => context.count(sku)`.
The agent infers the required context and tool names from the registry. Pass
the services at execution time or supply them through authorization. See the
[typed approval example](invocation.mts).

Both methods also accept an authenticated [Fetch Request](http.md) as the first argument.
For a [typed screen request](screen.md), import `createAgentHandler` from
`@agent-inside/core/ai-sdk`. It owns validation, preparation and reply delivery.
Ordinary text agents can return `turn.toResponse()` directly. A completed
[structured result](invocation.md#get-a-typed-result) requires a serializer.

## Create an agent

Start with `createAgent({ model, tools })` for a [direct connection](providers/README.md).
Map each operation name to a [tool](conversations.md#actions-and-existing-tools).
Add `storage` to persist conversations. Create the agent once and bind the
current caller on each run.

| Method                                  | Returns         | When to use it                                      |
| --------------------------------------- | --------------- | --------------------------------------------------- |
| `agent.run(message, options?)`          | `Promise<RunResult>` | Start a chat or supply a saved ID                   |
| `agent.runStreamed(message, options?)`  | `StreamedRun`  | Observe live progress and await the final result    |
| `agent.startThread({ scope }?)`         | `Thread`        | Keep a handle with a new `id`                       |
| `agent.resumeThread(id, { scope }?)`    | `Thread`        | Bind a saved ID and check ownership on the next run |
| `thread.run(message, options?)`         | `Promise<RunResult>` | Continue with the handle's owner and ID             |
| `thread.runStreamed(message, options?)` | `StreamedRun`  | Continue with progress events                       |
| `thread.resume(decision, options?)` | `Promise<RunResult>` | With interrupts enabled. [Approve or decline a stored action](confirmation.md) |
| `thread.recover(runId, options?)` | `Promise<RunResult>` | With checkpoints enabled. [Recover a saved execution](execution.md) |
| `thread.discard(runId, options?)` | `Promise<boolean>` | With checkpoints enabled. Discard an eligible read checkpoint. |

When you configure `storage.conversations` or use a [manual tool catalog](tools.md#share-a-catalog-across-requests), supply a server-derived
`scope` when you start or resume a thread, or on each direct agent run.
Authenticated agents derive the owner from `principal` instead.
A thread ID selects a conversation. A scope identifies who may use it.

A factory forwarding a broad `AgentOptions` may enable checkpoints. Its callers must provide a scope and use text turns. Use `satisfies AgentOptions` to retain the exact capabilities of a concrete configuration.

## Authenticated agents

When a tool declares permissions, configure the agent with [auth](../../sdk/typescript/auth/README.md).
When `createAuth` receives a permission catalog, both Agent and MCP reject unknown tool permissions at registration. Each user can still receive a subset of the catalog.
Pass a trusted principal on each agent run or bind it once with
`agent.startThread({ principal })`. The policy supplies the current services,
scope and grants on each turn. Callers cannot override them.

For dependency injection, validate extracted settings with `satisfies`.
Keep the inferred tool keys and service types.

```ts
import { createAgent, type AuthenticatedAgentOptions, type AuthenticatedRunOptions } from '@agent-inside/core';
import type { Principal } from '@agent-inside/auth';

const options = { model, tools, auth } satisfies AuthenticatedAgentOptions<typeof tools, Principal>;
const agent = createAgent(options);
const request = { principal, threadId } satisfies AuthenticatedRunOptions<Principal>;
const turn = await agent.run(message, request);
```

A separate MCP service can use `AuthenticatedMcpServerOptions<typeof tools>`
from `@agent-inside/mcp`. Its auth must verify bearer credentials. An in-app
session policy alone cannot do that.

## Run options

The following options describe an agent without an auth policy. For an
authenticated agent, pass `principal` plus optional `threadId`, `budget`,
`limits`, `output` and `signal`. A bound authenticated thread already owns its identity.
Use `ephemeral: { screen: 'inventory' }` for up to 16 KiB of JSON data
on run, streaming, recovery or continuation. Only generation and its review
receive this data. Resupply it on each invocation. It is never directly stored
in history, summaries, checkpoints or events. A model may copy it into a
saved answer or tool argument. Keep secrets in private `context`.

Authenticated resume and recovery accept `ephemeral`, `signal`, `limits` and, with checkpoints,
`budget`. Pass the original budget account. Read recovery meters new model calls.

Send one nonempty string. The runtime restores history. TypeScript infers
the tool names and required service context from the registered tools.
A thread handle accepts only its owner scope. Supply permissions, services and
cancellation on every run. Passing these to the constructor or putting a budget
on the thread handle throws before any model or tool is called.

| Option         | Default                                    | Meaning                                                                                                          |
| -------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `threadId`     | New UUID                                   | Agent only. Save the completed turn's ID per chat.                                                               |
| `scope`        | Optional for local, non-durable chat | Required for configured conversation stores, manual catalogs and durable execution without auth. Use trusted IDs such as `[tenantId, userId]`.           |
| `context`      | No services                                | Private object passed to tool handlers. Required for tools typed with a required context.                        |
| `allowedTools` | All tools                                  | Explicit list of registered names. Pass `[]` to deny every app tool. Explicit `undefined` is invalid.            |
| `budget`       | Startup budget, otherwise no account limit | Supply a token allowance at startup or per run. Use `{ limitTokens, usedTokens, accountId }` to share a balance. |
| `limits` | Startup ceilings | [Narrow steps, tokens, retries, output or timeout](invocation.md) for this call. |
| `output` | Text | Supply a Standard Schema with a JSON Schema input converter for a [typed result](invocation.md#get-a-typed-result). |
| `signal`       | No cancellation                            | Pass an `AbortSignal` from the request or an abort controller.                                                   |

The [budget](usage.md) can also specify `maxTurnTokens`, a transactional
`store`, [`holdTtlMs`](usage.md#abandoned-reservations), or `monthlyTokens` instead of `limitTokens`. Without an account ID
a per-run allowance follows the owner scope. A startup allowance covers
the entire agent. Changing a conversation ID never resets an account.

Never spread user JSON into run options. Derive permissions on the server
and enforce access inside each tool. See [permission changes](http.md#per-user-tool-permissions).

### Run without conversation history

```ts
const result = await agent.run('Summarize current stock', { threadId: null });
```

Omit `threadId` to start a chat. Pass an existing ID to continue it.
Pass `null` for one request without a thread. The agent skips conversation
locks, reads and writes. The same permissions, owner requirements, limits
and usage accounting still apply. The result has `threadId: null` and
the response omits `X-Thread-Id`. Interrupts and execution checkpoints
require a thread. A stored thread handle always keeps its own identity.

## RunResult

Use `turn.finishReason` to narrow `RunResult`.
On success, read the answer from `turn.text`. For application-specific terminal
objects see [structured replies](structured.md).

| Field          | Contract                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| `text`         | Accepted answer or English failure message                                                              |
| `runId`        | Server-side execution ID. Use it for [checkpoint recovery](execution.md). |
| `output`       | Validated result on a completed [typed run](invocation.md#get-a-typed-result) only |
| `threadId`     | ID attempted by this run. A failed first turn creates no saved conversation.                            |
| `usage`        | This run's `totalTokens` and USD `cost` (each nullable independently), plus per-inference `calls`                   |
| `budget`       | Optional post-settlement `limitTokens`, `usedTokens` and `remainingTokens`                              |
| `trace`        | Server-side routing decisions, calls, reviews and tool activity                                         |
| `errorCode`    | Machine-readable code on a failed turn. [Translate it in your app](http.md#translate-assistant-errors). |
| `toResponse()` | Fetch Response with the [client fields](http.md#share-one-agent) or an HTTP error                       |

Read `turn.usage.inputTokens` and `turn.usage.outputTokens` independently.
A missing count on any call makes that side of the total `null`.
Check each call's `usageStatus` before treating reported totals as a complete bill.

## Completion and recovery

| FinishReason   | Value             | What to do                                                                    |
| -------------- | ----------------- | ----------------------------------------------------------------------------- |
| Completed      | `completed`       | Display the answer and retain the ID                                          |
| Interrupted    | `interrupted` | Show `turn.interrupt.summary`, retain the thread ID and collect an explicit decision. |
| MaxSteps       | `max_steps`       | Ask for clarification or review the step limit                                |
| BudgetExceeded | `budget_exceeded` | Check remaining funds before another attempt                                  |
| Cancelled      | `cancelled`       | Stop displaying progress and account for work already done                    |
| Error          | `error`           | Check `errorCode`, e.g. `thread_not_found`, `unavailable` or `internal_error` |

Completed and interrupted runs persist their state. Use idempotency keys
for writes and [reconcile uncertain outcomes](confirmation.md#reconcile-an-uncertain-write).
A rejected reservation may have no balance. A settlement failure retains
observed usage but cannot confirm a balance. Reconcile it with your store.

Invalid configuration, malformed IDs, unknown tool names and malformed
reservation grants can throw. Handle these integration errors separately
from a failed RunResult. A well-formed ID under the wrong scope returns
`thread_not_found`. Never retry that request under an unscoped ID.

## Streaming

Pass the incoming POST directly to your agent after authenticating the caller
and limiting the request size. Choose how your route responds.

```ts
// JSON
return (await agent.run(request)).toResponse();
```

```ts
// Server-sent events
return agent.runStreamed(request).toResponse();
```

On the client, show progress while the agent works. The final reply arrives
after review. The stream contains no draft text or token deltas.

```ts
import { createAgentClient } from '@agent-inside/core/client';

const client = createAgentClient({ endpoint: '/api/chat' });
const result = await client.send(message, { onProgress: setProgress });
```

See [HTTP](http.md) for authorization, session storage and migration.
For structured output, pass the same explicit `serialize` function to
`toResponse({ serialize })` as for a completed turn.

### Observe events on the server

Use `events` for custom delivery or [steer and cancel](execution.md).
Choose one consumer per run, either `events` or `toResponse()`. Both
leave `result` available without starting a second execution.

```js
const { events, result } = agent.runStreamed(message, options);
for await (const event of events) {
  if (event.type === 'stage.started') console.log(event.stage);
}
const turn = await result;
```

Each event carries an attempt ID (`runId`), a root execution ID (`rootRunId`), a one-based `sequence` and a Unix timestamp in milliseconds (`timestamp`). Use the sequence for ordering within an attempt. The stream preserves these numbers, so a gap can mean a server-only event. A recovery starts a new attempt. Use `usage.recorded.entry.runId` to group charges across attempts of the same checkpointed run. Deduplicate by `entry.id`. Accounting uses the internal ledger even when the observer fails or nobody reads the stream.

Invalid messages and malformed thread IDs return an error RunResult before execution. In that case the iterator yields only `run.completed` and the server observer receives no events. A well-formed unknown ID enters execution for the storage lookup and emits both lifecycle events. Neither case calls a model.

Execution starts immediately. Consuming `events` is optional. A valid run emits
`run.started`, progress and finally `run.completed` with the same RunResult as
`result`. Inspect its finish reason even on completion. If execution rejects,
the iterator and result both report the failure. Pass a signal to cancel.
Never forward the full final event to the browser because it includes server diagnostics.

## Observing a run

Pass `onEvent(event)` to `createAgent` or `createStructuredAgent`. Import the readonly discriminated union `AgentEvent`
from the same entry point. Each accepted run has a random `runId`. Concurrent
runs on a shared agent can interleave. Use the pair `(runId, stepId)` to
correlate progress with `turn.trace`. IDs are diagnostic, never credentials.

| Event | Meaning |
| --- | --- |
| `run.started` | The run entered execution. HTTP parsing and configuration checks are outside the run. |
| `route.selected` | Minimum difficulty and selected model tier. |
| `stage.started` / `stage.completed` | One classification, generation, review or compaction attempt. Completion includes status, reported tokens and the model when known. |
| `review.completed` | The review step links its verdict to a generation or summary via `targetStepId`. A rejected generation still costs tokens. |
| `tool.started` / `tool.completed` | Local dispatch after validation and review. Includes built-in reply tools. Completion distinguishes completed, proposed, confirmation_required, rejected, failed and cancelled. |
| `usage.recorded` | Server only. One immutable usage entry per attempted model call or tool dispatch. |
| `run.completed` | One final status after settlement and any history write, including failures and cancellation. Includes totalTokens and a stable errorCode when available. |

`startedAt` is Unix time in milliseconds. `durationMs` measures elapsed time.
Nested work can reference an enclosing tool with `parentStepId`.
Use `tool.completed.status` to inspect a local Action.
See [confirmation and resume](confirmation.md).

The observer receives metadata only. Keep model and tool names free of
personal information. Arguments, prompt text, outputs, thread IDs, scope
and exception details stay out of observer events. The progress events
match `runStreamed()`. The trusted stream additionally carries a thread ID
on start and a RunResult on success or a resolved failure. HTTP SSE keeps its
own wire format. Receiving headers does not imply completion.

Callbacks run synchronously in event order. Returned promises are not awaited.
Failures are isolated. Use a fast callback and arrange durable audit logging
inside the business transaction if required. Authorization stays in the
policy and tool. Use `turn.usage` for accounting. A failed stage without
reported usage can have zero observed tokens.

### Report a turn on the server

`summarizeRun(turn, imageUsage)` from `@agent-inside/core` returns
`completedTools` (unique names in trace order), `model` (the last generation,
or null), `inputTokens` and `outputTokens`. Optional extra calls supply both
counts. Pass null for an unknown count and undefined for a skipped call.
An unknown count makes only that sum null. This report never modifies
`turn.usage`, costs or budget settlement. Keep tool names server-side.

## Choosing the boundary

| Entry point               | Tool registration                                       | Admission                                                                         |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `createAgent`             | Use the root `tool` builder with every model adapter. | `budget: { limitTokens }` or a [provider-specific reservation](providers/README.md) |
| [`run(request)` and `runStreamed(request)`](http.md) | Serve JSON or SSE | Authenticate and limit request size first |
| `createAgentHandler` from `/ai-sdk` | Portable tools scoped by `prepare`                        | `allow` runs after validation and before preparation                              |
| `createStructuredAgent` | Named reads for text, terminal tools for typed replies  | Token allowance or a reservation with `maxOutputTokens`                           |
| `createModelAssistant`    | Core operations or provider-hosted tools   | Host owns request admission and billing                                           |

SDK adapters reject raw
operation options because only the builder binds their approval checks.
For HTTP admission on a structured plan, put `allow` on
[`handleAssistant`](http.md). Only a literal `true` admits a request
when a callback is provided. Plain conversation factories reject `allow`.

## Lower-level APIs

| When you need                                         | Entry point                                                |
| ----------------------------------------------------- | ---------------------------------------------------------- |
| One fixed model or your own review policy             | `createModelAssistant({ model, tools }).open().send(text)` |
| Custom classification or inference                    | `createModelAssistant({ routing, tools, infer })`          |
| Typed replies, terminal tools and custom step queries | `createSessionAssistant` or `runTurn`                      |
| Zod tool definitions and AI SDK adapters              | `@agent-inside/core/tools` and `@agent-inside/core/ai-sdk` |

Import `createModelAssistant`, `createSessionAssistant` and `runTurn` from `@agent-inside/core/experimental/agent`. The `open` API serializes sends on the same session. Its
`state()` returns the full packed envelope. It runs Jev review only if
the host wires a review policy. The low-level `dispatch: 'each'` runs
the valid subset of a batch and can cause partial execution.

## TypeScript setup

The root entry runs direct providers with Core alone. Import `createAgent` from `@agent-inside/core/ai-sdk` for SDK models. Include the matching `@types/node` in development dependencies for Node HTTP and Buffer types. The first conversation is checked with TypeScript 5.9, `strict` and `NodeNext`.

With `exactOptionalPropertyTypes` also enabled, AI SDK 6.0.220 reports generic tool type errors in its declaration file. If your project permits it, `skipLibCheck` skips declaration checks while retaining type checks on your application. The direct `/structured` entry avoids the AI SDK dependency and is tested with exact optional properties and full declaration checks.

The [source map](../../sdk/typescript/core/src/README.md) links the public APIs to routing, execution, context and provider modules.

To try the local build in a separate application, [pack the core workspace](../../CONTRIBUTING.md#try-the-package-in-another-project).

## Public API boundary

Use the root package for agents, threads and turns. Use `/tools` for shared
operations, `/client` and `/errors` in the browser, `/context` for transcripts,
`/structured` for typed replies and `/presentation` for read-only cards. Connection adapters
live under `/cloudflare`, `/openrouter`, `/vercel` and `/ai-sdk`.

## Compatibility before 1.0

Public entry points preserve source compatibility within a minor series.
The [context guide](context.md) lists the public transcript, reply and storage
helpers. Other exports of `/context` and `/context/schema` are experimental,
as are `/presentation` and paths under `/experimental/`. Experimental APIs
may change in any release. Internal files are excluded from package exports.
Detailed routing decisions in `turn.trace` and the monthly ledger layout
are experimental. Use `onEvent` for lifecycle notifications. The versioned
thread format has a separate [storage contract](execution.md).

The [API reports](../../test/api/) list the status of every entry point.

## Choose your packages

Start with `@agent-inside/core`. Install any extensions at the same exact
version as Core.

| Integration | Add to Core | Additional dependencies |
| --- | --- | --- |
| MCP over HTTP | [`@agent-inside/mcp`](mcp.md) | `zod@^4.5.4` |
| Personal tokens or OAuth | [`@agent-inside/auth`](../../sdk/typescript/auth/) | `@cloudflare/workers-oauth-provider@^1.4.2` for Workers OAuth |
| NestJS injection | [`@agent-inside/nestjs`](../../sdk/typescript/nestjs/) | `@nestjs/common@^12.0.0` and provider peers |
| OpenTelemetry | [`@agent-inside/otel`](../../sdk/typescript/otel/) | `@opentelemetry/api@^1.10.0` |

For a direct Chat Completions connection, Core alone is enough.
Start with the four primary Core entry points (`@agent-inside/core`, `/provider`, `/client`, `/testing`);
provider adapters and specialized subpaths list any additional peer dependencies below.

| Core import | Role | Install alongside Core |
| --- | --- | --- |
| `@agent-inside/core` | Primary API (`tool`, `createAgent`, `createToolCatalog`, `definePermissions`, `readAgentRequest`, stores, budgets, errors) | Nothing |
| `@agent-inside/core/provider` | Custom and OpenAI-compatible providers (`defineProvider`, `openAICompatible`, `DecisionProvider`) | Nothing |
| `@agent-inside/core/client` | Headless SSE/JSON client (`createAgentClient`, `createReplyDecoder`) | Nothing |
| `@agent-inside/core/testing` | Custom `ThreadStore` / `BudgetStore` conformance tests (`testThreadStore`, `testBudgetStore`) | Nothing |
| `/http`, `/errors`, `/context`, `/structured`, `/experimental/structured` | Additional HTTP, error formatting, context, and structured helpers | Nothing |
| `/tools`, `/context/schema`, `/presentation`, `/cloudflare` | Portable tool helpers, context schemas, presentation helpers, and Workers AI adapter | `zod@^4.5.4` |
| `/ai-sdk`, `/vercel`, `/experimental/agent` | AI SDK 6 and Vercel provider adapters | `ai@^6.0.191` and `zod@^4.5.4` |
| `/openrouter` | OpenRouter provider adapter | AI SDK 6, Zod 4 and [OpenRouter peers](providers/openrouter.md) |

Tool schemas in the root API use Standard Schema and Standard JSON Schema. Install Zod 4 when your tools use Zod.
