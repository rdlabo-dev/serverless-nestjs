# Developer guide

Start with a screen people already use. In the [music example](../examples/typescript/music.mjs),
the app supplies the current listener’s library through [private context](http.md#pass-private-context-to-a-read).
The tool returns just the last saved title.

| Start with | First run | Next step |
| --- | --- | --- |
| MCP only (Node.js) | [Run the shared example](../README.md#try-it-offline) | [Connect your own route](../sdk/typescript/mcp/README.md#connect-a-route) |
| JavaScript / TypeScript | [Chat and MCP without an API key](../README.md#try-it-offline) | [Connect a live model](../README.md#first-conversation) |
| Python | [Build a wheel and query SQLite](python.md) | [Connect a live model](python.md#connect-a-chat-completions-model) |
| Rust | [Build the shared runtime](../runtime/README.md#reproduce) | [Explore the bindings](../runtime/BOUNDARIES.md) |

Core ships WebAssembly built from the same Rust code as the Python wheel. Swift and Kotlin are desktop replay targets.
The integration guides below cover the JavaScript and TypeScript packages.

[Portable tool contract and conformance status](tool-contract.md)

## JavaScript and TypeScript

[Installation and dependencies](install.md) · [Runnable examples](examples.md) · [API reference](api.md)

For [delegated access](../sdk/typescript/mcp/README.md#explain-what-a-connection-can-do), run
`node examples/typescript/access.mjs` after setup. The [offline example](../examples/typescript/access.mjs)
covers personal notes, shared projects and a changing expense limit.

For the [inventory walkthrough](../README.md#javascript-and-typescript), register the lookup with `createAgent({ model, tools: { stock } })`.
Create the agent once, then open a thread
for each conversation. Each call to `thread.run()` returns a result with the
answer, completion status and usage. [Learn about threads](conversations.md).

## From a lookup to a reservation

| User request | What to expose | What your app controls |
| --- | --- | --- |
| “How many are left?” | [A read](http.md#pass-private-context-to-a-read) | The account, store and records the caller can see |
| “Fill in six bottles for me.” | [A form proposal](screen.md) | Which fields appear and when the user submits |
| “Reserve six bottles.” | [An action with required approval](confirmation.md) | The preview, confirmation UI and atomic inventory update |

Each row is an independent choice. A read-only assistant needs just the first.
See [how a restaurant app uses its existing services](restaurant.md).

## Build your integration

| I want to                  | Start here                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Try it without credentials | [Offline walkthrough](../README.md#try-it-offline)                                                                                                |
| Connect my provider        | [OpenAI-compatible Chat Completions](providers/chat-completions.md), [OpenRouter](providers/openrouter.md), [Vercel](providers/vercel.md), [Workers AI](providers/cloudflare.md) or [AI SDK](providers/README.md#ai-sdk) |
| Add chat and MCP to NestJS | [NestJS module](../sdk/typescript/nestjs/README.md) and [Lambda example](../examples/typescript/serverless-nestjs/) |
| Return data to MCP and text to chat | [Share a read and format its reply](screen.md#register-a-catalog-once) |
| Confirm a specific write | [Pause and resume a reviewed action](confirmation.md) |
| Get typed data | [Validate the answer with Zod](invocation.md#get-a-typed-result) |
| Bound one request | [Steps, retries, tokens and cancellation](invocation.md) |
| Upgrade an existing integration | [Breaking changes and migration](tool-migration.md) and [portable contract](tool-contract.md) |
| Add a lookup or a write    | [Declare tools and confirm actions](conversations.md#actions-and-existing-tools)                                                          |
| Serve multiple users       | [Server example](../examples/typescript/server.mjs) and [thread ownership](conversations.md#continue-a-thread)                                          |
| Remember corrections       | [History, recent messages and compaction](context.md)                                                                                     |
| Limit spending             | [Reservations, usage and cost](usage.md)                                                                                                  |
| Connect a browser          | [HTTP and translated errors](http.md)                                                                                                     |
| Propose UI actions         | [Typed requests and cards](screen.md) and [shared tool checks](tools.md)                                                                     |
| See a real integration     | [Restaurant booking and order tools](restaurant.md)                                                                                           |
| Keep history on the device | [Client-owned history and gaps](context.md) |
| Correct a running task | [Steering and recovery](execution.md#correct-a-running-task) |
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

From a checkout of this directory, run `npm ci` and `npm run verify`. The suite runs the build, type checks, Node and Vitest tests, and the [offline comparison](../eval/README.md). No sibling project, model credentials or network calls to a model are required.

### TypeScript setup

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
