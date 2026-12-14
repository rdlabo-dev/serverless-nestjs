# Developer guide

Start with [one conversation](README.md#first-conversation).

## Five concepts

A **Provider** connects models. A **Tool** exposes one app operation.
Create an **Agent** once with both. Each `run` returns a **Turn**.
Keep a **Thread** for follow-ups, or pass the previous turn's `threadId`
to the agent. [See both execution styles and streaming](docs/conversations.md).

[Agent methods](docs/api.md#create-an-agent) · [Run options](docs/api.md#run-options) · [Turn fields](docs/api.md#turn) · [Errors](docs/api.md#completion-and-recovery) · [Streaming](docs/api.md#streaming)

## Build your integration

| I want to                  | Start here                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Try it without credentials | [Offline walkthrough](README.md#try-it-offline)                                                                                                |
| Connect my provider        | [OpenRouter](examples/openrouter.md), [Vercel](examples/vercel.md), [Workers AI](examples/cloudflare.md) or [AI SDK](docs/providers.md#ai-sdk) |
| Confirm a specific write | [Pause and resume a reviewed action](docs/confirmation.md) |
| Get typed data | [Validate the answer with Zod](docs/invocation.md#get-a-typed-result) |
| Bound one request | [Steps, retries, tokens and cancellation](docs/invocation.md) |
| Add a lookup or a write    | [Declare tools and confirm actions](docs/conversations.md#actions-and-existing-tools)                                                          |
| Serve multiple users       | [Server example](examples/server.mjs) and [thread ownership](docs/conversations.md#continue-a-thread)                                          |
| Remember corrections       | [History, recent messages and compaction](docs/context.md)                                                                                     |
| Limit spending             | [Reservations, usage and cost](docs/usage.md)                                                                                                  |
| Connect a browser          | [HTTP and translated errors](docs/http.md)                                                                                                     |
| Propose UI actions         | [Screen assistant](docs/screen.md) and [shared tool checks](docs/tools.md)                                                                     |
| See a real integration     | [Restaurant booking and order tools](docs/restaurant.md)                                                                                           |
| Contribute                 | [Development and checks](CONTRIBUTING.md)                                                                                                      |

## Production checklist

- Bind tool data, conversation storage and billing scope to the authenticated account. Check access again when a role or tenant changes.
- Validate inputs and keep secrets out of model-visible results. Require explicit, single-use approval for writes and make retries idempotent.
- Set a per-turn limit and use a shared transactional budget for concurrent callers. An in-flight call can exceed the stop threshold.
- Store history privately. Return public replies to the client and keep traces on the server.
- Exercise declined actions, unavailable reviewers, exhausted budgets and cross-account thread IDs with your own tools. Evaluate live answer quality separately from the offline walkthrough.

## Advanced integrations

Use [typed replies](docs/structured.md) for custom terminal results. See
[how the turn loop works](docs/architecture.md) and [design decisions inspired by Codex](CODEX.md)
when changing execution policy.

## Choosing the boundary

Start with `createAgent({ provider, tools })`. The map key names each
operation. Use `tool({ kind: ToolKind.Read, ... })` for a lookup and
`tool({ kind: ToolKind.Action, approve, execute, ... })` for a confirmed write.
A plain AI SDK tool keeps SDK semantics. An SDK tool with `needsApproval`
is never executed locally by the model session.

| Entry point               | Tool registration                                       | Admission                                                                         |
| ------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `createAgent`             | Portable operations, plus SDK tools on AI SDK providers | `budget: { limitTokens }` or a [provider-specific reservation](docs/providers.md) |
| `createAgent` with a request schema | Server tools scoped by `prepare`                        | `allow` runs after validation and before preparation                              |
| `createStructuredAgent` | Named reads for text, terminal tools for typed replies  | Token allowance or a reservation with `maxOutputTokens`                           |
| `createModelAssistant`    | AI SDK map or array of named operations   | Host owns request admission and billing                                           |

SDK adapters reject raw
operation options because only the builder binds their approval checks.
For HTTP admission on a structured plan, put `allow` on
[`handleAssistant`](docs/http.md). Only a literal `true` admits a request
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

From a checkout of this directory, run `npm ci` and `npm run verify`. The suite runs the build, type checks, Node and Vitest tests, and the [offline comparison](eval/README.md). No sibling project, model credentials or network calls to a model are required.

### TypeScript setup

The root entry uses AI SDK 6. Include the matching `@types/node` in development dependencies for Node HTTP and Buffer types. The first conversation is checked with TypeScript 5.9, `strict` and `NodeNext`.

With `exactOptionalPropertyTypes` also enabled, AI SDK 6.0.220 reports generic tool type errors in its declaration file. If your project permits it, `skipLibCheck` skips declaration checks while retaining type checks on your application. The direct `/structured` entry avoids the AI SDK dependency and is tested with exact optional properties and full declaration checks.

The [source map](packages/core/src/README.md) links the public APIs to routing, execution, context and provider modules.

To try the local build in a separate application, [pack the core workspace](CONTRIBUTING.md#try-the-package-in-another-project).

## Public API boundary

Use the root package for agents, threads and turns. Use `/tools` for shared
operations, `/client` and `/errors` in the browser, `/context` for transcripts,
`/structured` for typed replies and `/screen` for UI plans. Connection adapters
live under `/cloudflare`, `/openrouter`, `/vercel` and `/ai-sdk`.

Paths under `@agent-inside/core/experimental/` are outside the compatibility
commitment and may change in any release. These cover custom loops (`agent`),
raw transport (`responses`), memory schemas (`context-schema`) and custom
request planning (`structured`). Internal files have no import contract.

Before changing an exported type, run `npm run api:update` and review the
[declaration reports](api/). `npm run verify` checks for drift and installs
tarballs in isolated Agent and MCP applications. Both compile with strict
TypeScript and emit declarations. AI SDK 6 has declaration errors under
`exactOptionalPropertyTypes`, so the Agent fixture checks this additional
flag on application code separately. The MCP fixture checks it throughout.
