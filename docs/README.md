# Developer guide

“A table for four tonight?” Your app already checks availability. Give
the assistant that lookup as a tool. When the guest asks “For six?”,
the thread carries the first question forward.

## JavaScript and TypeScript

[Run the two questions](install.md#ask-about-a-table), then replace
`venue.findTables` with your service. Keep the same tool when you
[change models](providers/README.md) or [connect an MCP client](../sdk/typescript/mcp/README.md#connect-a-route).
For MCP alone, the client supplies the model.

Already using 0.1.0? [Upgrade clients and pending operations](tool-migration.md#upgrade-order-from-010)
before enabling new approvals. Look up individual options in the [API reference](api.md).

## Python

[Ask about a table in Python](python.md) with a typed function and a model.
The [SDK comparison](python.md#moving-between-typescript-and-python) covers
which parts of the conversation your Python application manages.

## From a lookup to a reservation

An available table is still unbooked. For a guest with an existing booking,
choose the operation that matches their request.

| What someone asks | What to give them | What your app controls |
| --- | --- | --- |
| “What time is my booking?” | [A lookup](http.md#pass-private-context-to-a-read) | Which booking the caller can see |
| “What would four cost?” | [A read-only preview](tools.md#ask-what-would-change) | Who can see the quote |
| “Put four on the form.” | [A form proposal](screen.md) | Which fields change and when the user submits |
| “Change it to four.” | [An action with approval](confirmation.md) | The confirmation screen and the version checked when saving |

See how the [restaurant example](restaurant.md) calls existing services.
To test a declined action or a correction without model charges, use the
[scripted examples](examples.md).

## Build your integration

### Put it in an app

- [Serve chat over HTTP](http.md) or [use NestJS](../sdk/typescript/nestjs/README.md). The [Lambda example](../examples/typescript/serverless-nestjs/) includes deployment steps.
- [Keep a conversation per user](conversations.md#continue-a-thread), [stream progress](api.md#streaming) and [manage history](context.md).
- [Send photos and files](client-input.md) or [return structured responses](structured.md).
- [Return typed data](invocation.md#get-a-typed-result) or [format a shared read for chat and MCP](screen.md#register-a-catalog-once).

### Control what can happen

- [Limit tools by user](http.md#per-user-tool-permissions) and [show what a delegated connection can do](../sdk/typescript/mcp/README.md#explain-what-a-connection-can-do).
- [Bound a single turn](invocation.md) and [share a spending limit across requests](usage.md).
- [Correct a running task](execution.md#correct-a-running-task) and [recover a write after a lost response](execution.md).

## Production checklist

- Bind tool data, conversation storage and billing scope to the authenticated account. Check access again when a role or tenant changes.
- Validate inputs and keep secrets out of model-visible results. Require explicit, single-use approval for writes and make retries idempotent.
- Set a per-turn limit and use a shared transactional budget for concurrent callers. An in-flight call can exceed the stop threshold.
- Store history privately. Return public replies to the client and keep traces on the server.
- Exercise declined actions, unavailable reviewers, exhausted budgets and cross-account thread IDs with your own tools. Evaluate live answer quality separately from the offline walkthrough.

## Test a local preview

Run `npm ci` and `npm run preview` at the repository root. The consumer tests install local archives and check exported files, types and matching versions. Install the resulting archives you need together in one npm command. Keep all Agent Inside packages on the same build.

For changes to the SDKs, see [contributing](../CONTRIBUTING.md), the
[shared runtime](../runtime/README.md#reproduce) and the
[tool contract](tool-contract.md). Swift and Kotlin are internal replay targets.

## Advanced integrations

Use [typed replies](structured.md) for custom terminal results. See
[how the turn loop works](architecture.md) and [design decisions inspired by Codex](codex.md)
when changing execution policy.

## Choosing the boundary

For a direct connection, start with `createAgent({ model, tools })`. The map key names each
operation. Use `tool({ kind: ToolKind.Read, ... })` for a lookup and
`tool({ kind: ToolKind.Action, approval: 'required', preview, execute, ... })` for a confirmed write.
The [AI SDK adapter](tools.md) accepts Core operations and eligible
provider-hosted tools. Define every local handler with Core.

| Entry point               | Tool registration                                       | Admission                                                                         |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `createAgent`             | Use the root `tool` builder with every model adapter. | `budget: { limitTokens }` or a [provider-specific reservation](providers/README.md) |
| `handleAgent` from `/http` | Run a registered agent with a validated message | Authenticate and limit request size before calling the handler |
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

## Local verification

From the repository root, run `npm ci` and `npm run verify`. The suite runs the build, type checks, Node and Vitest tests, and the [offline comparison](../eval/README.md). No sibling project, model credentials or network calls to a model are required.

## TypeScript setup

The root entry runs direct providers with Core alone. Import `createAgent` from `@agent-inside/core/ai-sdk` for SDK models. Include the matching `@types/node` in development dependencies for Node HTTP and Buffer types. The first conversation is checked with TypeScript 5.9, `strict` and `NodeNext`.

With `exactOptionalPropertyTypes` also enabled, AI SDK 6.0.220 reports generic tool type errors in its declaration file. If your project permits it, `skipLibCheck` skips declaration checks while retaining type checks on your application. The direct `/structured` entry avoids the AI SDK dependency and is tested with exact optional properties and full declaration checks.

The [source map](../sdk/typescript/core/src/README.md) links the public APIs to routing, execution, context and provider modules.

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
