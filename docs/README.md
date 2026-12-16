# Developer guide

[Run the offline demo](../README.md#watch-a-mistake-get-caught) to see a wrong
lookup corrected before execution. Then [start a conversation](../README.md#first-conversation)
in one file or [share tools with MCP](../examples/shared.mjs).

## Choose an integration

- **Server-owned chat.** Use `createAgent` from the root for a custom provider or from `/ai-sdk` for AI SDK models. Keep the [conversation](conversations.md) on the server. Use [messageHistory](context.md) when your app already stores messages.
- **Client-owned chat.** Use `createAgentHandler` from `/ai-sdk` and a [transcript archive](context.md) when only the device can decrypt history. Pass incomplete history explicitly and keep the last usable checkpoint until the gap is resolved.
- **Approval over HTTP.** Run the [shop example](../examples/approval.mjs) to see how the [client](http.md) validates an early reply and handles a confirmation request before the server resumes the write.
- **Chat and MCP.** Start with [shared permissions](../examples/shared.mjs). The [restaurant example](../examples/restaurant/) adds separate limits for business operations and model usage.

For [delegated access](../packages/mcp/README.md#explain-what-a-connection-can-do), run
`node examples/access.mjs` after setup. The [offline example](../examples/access.mjs)
covers personal notes, shared projects and a changing expense limit.

## Install from npm

Choose the [packages and peers](../README.md#install-in-another-project) for your provider.
MCP, NestJS and OpenTelemetry each require the matching version of Core.

## Learn the basics

For a task that changes mid-run, see [steering and recovery](execution.md#correct-a-running-task).
Use a [deterministic screen reply](screen.md) when the application can compute
the answer from a trusted read. Let the model choose further reads when the
task requires comparisons or a proposal. Keep the decision to commit a
change behind [authorization and approval](confirmation.md).

## Five concepts

A **Provider** connects models. A **Tool** exposes one app operation.
Create an **Agent** once with both. Each `run` returns a **RunResult**.
Keep a **Thread** for follow-ups, or pass the previous turn's `threadId`
to the agent. [See both execution styles and streaming](conversations.md).

[Agent methods](api.md#create-an-agent) · [Run options](api.md#run-options) · [RunResult fields](api.md#runresult) · [Errors](api.md#completion-and-recovery) · [Streaming](api.md#streaming)

## Build your integration

| I want to                  | Start here                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Try it without credentials | [Offline walkthrough](../README.md#try-it-offline)                                                                                                |
| Connect my provider        | [OpenRouter](providers/openrouter.md), [Vercel](providers/vercel.md), [Workers AI](providers/cloudflare.md) or [AI SDK](providers/README.md#ai-sdk) |
| Add chat and MCP to NestJS | [NestJS module](../packages/nestjs/README.md) and [Lambda example](../examples/serverless-nestjs/) |
| Return data to MCP and text to chat | [Share a read and format its reply](screen.md#register-a-catalog-once) |
| Confirm a specific write | [Pause and resume a reviewed action](confirmation.md) |
| Get typed data | [Validate the answer with Zod](invocation.md#get-a-typed-result) |
| Bound one request | [Steps, retries, tokens and cancellation](invocation.md) |
| Add a lookup or a write    | [Declare tools and confirm actions](conversations.md#actions-and-existing-tools)                                                          |
| Serve multiple users       | [Server example](../examples/server.mjs) and [thread ownership](conversations.md#continue-a-thread)                                          |
| Remember corrections       | [History, recent messages and compaction](context.md)                                                                                     |
| Limit spending             | [Reservations, usage and cost](usage.md)                                                                                                  |
| Connect a browser          | [HTTP and translated errors](http.md)                                                                                                     |
| Propose UI actions         | [Typed requests and cards](screen.md) and [shared tool checks](tools.md)                                                                     |
| See a real integration     | [Restaurant booking and order tools](restaurant.md)                                                                                           |
| Contribute                 | [Development and checks](../CONTRIBUTING.md)                                                                                                      |

## Production checklist

- Bind tool data, conversation storage and billing scope to the authenticated account. Check access again when a role or tenant changes.
- Validate inputs and keep secrets out of model-visible results. Require explicit, single-use approval for writes and make retries idempotent.
- Set a per-turn limit and use a shared transactional budget for concurrent callers. An in-flight call can exceed the stop threshold.
- Store history privately. Return public replies to the client and keep traces on the server.
- Exercise declined actions, unavailable reviewers, exhausted budgets and cross-account thread IDs with your own tools. Evaluate live answer quality separately from the offline walkthrough.

## Test a local preview

Run `npm ci` and `npm run preview` at the repository root. The consumer tests install local archives and check exported files, types and matching versions. Install the resulting archives you need together in one npm command. Keep all Agent Inside packages on the same build.

## Advanced integrations

Use [typed replies](structured.md) for custom terminal results. See
[how the turn loop works](architecture.md) and [design decisions inspired by Codex](codex.md)
when changing execution policy.

## Choosing the boundary

Start with `createAgent({ provider, tools })`. The map key names each
operation. Use `tool({ kind: ToolKind.Read, ... })` for a lookup and
`tool({ kind: ToolKind.Action, approve, execute, ... })` for a confirmed write.
A plain AI SDK tool keeps SDK semantics. An SDK tool with `needsApproval`
is never executed locally by the model session.

| Entry point               | Tool registration                                       | Admission                                                                         |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `createAgent`             | Portable operations at the root. The `/ai-sdk` factory also accepts SDK tools. | `budget: { limitTokens }` or a [provider-specific reservation](providers/README.md) |
| `handleAgent` from `/http` | Run a registered agent with a validated message | Authenticate and limit request size before calling the handler |
| `createAgentHandler` from `/ai-sdk` | Server tools scoped by `prepare`                        | `allow` runs after validation and before preparation                              |
| `createStructuredAgent` | Named reads for text, terminal tools for typed replies  | Token allowance or a reservation with `maxOutputTokens`                           |
| `createModelAssistant`    | AI SDK map or array of named operations   | Host owns request admission and billing                                           |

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

## Local verification

From a checkout of this directory, run `npm ci` and `npm run verify`. The suite runs the build, type checks, Node and Vitest tests, and the [offline comparison](../eval/README.md). No sibling project, model credentials or network calls to a model are required.

### TypeScript setup

The root entry runs direct providers with Core alone. Import `createAgent` from `@agent-inside/core/ai-sdk` for SDK models. Include the matching `@types/node` in development dependencies for Node HTTP and Buffer types. The first conversation is checked with TypeScript 5.9, `strict` and `NodeNext`.

With `exactOptionalPropertyTypes` also enabled, AI SDK 6.0.220 reports generic tool type errors in its declaration file. If your project permits it, `skipLibCheck` skips declaration checks while retaining type checks on your application. The direct `/structured` entry avoids the AI SDK dependency and is tested with exact optional properties and full declaration checks.

The [source map](../packages/core/src/README.md) links the public APIs to routing, execution, context and provider modules.

To try the local build in a separate application, [pack the core workspace](../CONTRIBUTING.md#try-the-package-in-another-project).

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

The [API reports](../test/api/) list the status of every entry point.

| Core import | Install alongside Core |
| --- | --- |
| Root, `/http`, `/client`, `/errors`, `/provider`, `/context`, `/structured`, `/experimental/structured` | Nothing |
| `/tools`, `/context/schema`, `/presentation`, `/cloudflare` | Zod 4 |
| `/ai-sdk`, `/vercel`, `/experimental/agent` | AI SDK 6 and Zod 4 |
| `/openrouter` | AI SDK 6, Zod 4 and [OpenRouter peers](providers/openrouter.md) |

Tool schemas in the root API use Standard Schema and Standard JSON Schema. Install Zod 4 when your tools use Zod.

Before changing an exported type, run `npm run api:update` and review the
[declaration reports](../test/api/). `npm run verify` checks for drift and installs
tarballs in isolated Agent and MCP applications. Both compile with strict
TypeScript and emit declarations. AI SDK 6 has declaration errors under
`exactOptionalPropertyTypes`, so the Agent fixture checks this additional
flag on application code separately. The MCP fixture checks it throughout.
