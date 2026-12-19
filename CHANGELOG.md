# Changelog

## Unreleased

- TypeScript and Python chat can quote a change and request approval from
  a single action with `preview`. MCP registration stays explicit.
- **Breaking Python change.** An omitted `preview_enabled` now shares the
  preview display with chat under the action's access check. Before upgrading,
  set `preview_enabled=False` on confirmation-only previews. Explicit Python
  visibility and TypeScript approval policies keep their existing behavior.

## 0.3.0

### One agent for chat, screens and MCP tools

- [Try TypeScript or Python in the Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/).
  Inspect the model request, review and MCP tool definitions without an API key.
- **Breaking TypeScript change.** Register only `createAgent({ model, tools })`.
  Supply trusted context, scope and per-user allowances from your app. Use `createAuth` for MCP.
  Attach durable conversations with `agent.threads`. Pass instructions,
  limits, observers and budgets per invocation.
  Pass a plain tool map to chat and MCP. Publish forecasts with `previewOf`.
  Resolve effective OAuth grants into the caller's context before MCP dispatch.
  Replace handwritten `ReadTool` objects with `tool()` for direct models.
  Use `reservedTokens` from `@agent-inside/core` for both fixed and estimated
  reservations. It replaces `reservedResponseTokens` from `/structured`.
  Choose one of `maxTurnTokens` and `maxOutputTokens` for a reservation.
  Monthly budgets use a fixed hold. Set generation limits on the run.
  Use `PortableTools` for the shared tool map.
  Agent delegation and parent/root run IDs have been removed. Resolve pending
  delegated actions before upgrading. Snapshots containing delegated commands are rejected.
  Workspace `stepUp` receives the registered tool object. Compare it by identity.
  Old catalog configurations and unprocessed scope arrays are rejected.
  [Migrate existing settings](docs/typescript/tool-migration.md)
- **Breaking Python change.** Register every function in `tools`. Published previews now use the preview function name. A public preview must pass both read and preview access checks and cannot use automatic pagination. Mark writes
  with `@tool(kind=ToolKind.ACTION)` and drafts with `@tool(kind=ToolKind.PROPOSAL)` before moving them out of
  `actions` and `proposals`. Undecorated functions are reads.
  Implement `review` and optional `classify(question)` on the model provider.
  The Python agent no longer accepts `reviewer` or a per-run `routing` argument.
- Python can resume conversations by ID using `agent.threads(store)`, return
  typed answers through `result.output` and draft edits as proposals.
  Use `run_streamed` to follow progress. Use `thread.resume` for decisions
  and `thread.recover` for recovery. Standalone cancellations belong to the host.
- Both SDKs use the Rust runtime to page large tool results.

### Serve the same agent over JSON and SSE

- **Breaking HTTP change.** Remove `handleAgent`. Return
  `(await agent.run(request, options)).toResponse()` for JSON or
  `agent.runStreamed(request, options).toResponse()` for SSE. Keep authorization
  and session updates in your route. [HTTP migration](https://github.com/rdlabo-dev/agent-inside/blob/v0.3.0/docs/typescript/http.md)
- Test custom thread and budget stores with `@agent-inside/core/testing`.
  The examples cover approval and storage, with smoke checks for Bun and Deno.

- **Breaking tool access change.** Replace permission lists and visibility
  callbacks with `enabled` on each tool. For shared chat, include the current
  membership revision in the conversation scope.
  Pass trusted context to chat and MCP. Set `enabled` explicitly on every MCP
  tool. Move screen availability checks to the tool. OAuth scopes still
  restrict delegated access. In Python use `@tool`
  with `enabled` instead of filtering by name on the agent.
  Settle pending writes before upgrading. Start new conversations after the
  storage key and snapshot changes.

### Tool inputs and runtime fixes

- Closed model inputs reject undeclared fields before parsing, including
  nested objects and array elements. An action or proposal rejected for extra
  fields needs new user input before another attempt. Explicitly open schemas
  still accept extra fields.
- Cancelling a queued HTTP request returns 499 even while an earlier request
  is still uploading. Later requests keep their place in the thread.
- Python tools accept nullable annotations such as `str | None` on CPython 3.12 and 3.13.
- The shared Rust runtime now handles billing, budget checks, provider failures
  and evidence rules. Python and Workers replay report complete usage summaries.

### Upgrade from 0.2.0

- **Breaking Python registration changes.** Replace bare `-> dict` return
  annotations with a `TypedDict` or project the result to a supported type.
  Keyword-only `context` is supplied by the host. Rename any model input
  that used this parameter. [Python tools](https://github.com/rdlabo-dev/agent-inside/blob/v0.3.0/docs/python/tools.md)

- **Breaking TypeScript registration changes.** Import `createAgent` from
  `@agent-inside/core`. For AI SDK models, pass `model: aiSdk(languageModel)`
  using `aiSdk` from `@agent-inside/core/ai-sdk`. Use `agent.handle` for HTTP
  and `agent.run(message, { output })` for structured results. Use `ToolKind.Read`,
  `ToolKind.Action` or `ToolKind.Proposal` in typed definitions.

- **Breaking TypeScript imports.** Import shared tools, HTTP helpers, errors,
  `scopeGrant` and `Usage` from `@agent-inside/core`. Structured calls also report
  incomplete token totals as `null`. The experimental entry points and
  `/presentation` are removed. See the [import guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.3.0/docs/typescript/tool-migration.md#core-imports).

- **Breaking change for NestJS apps.** Remove `@agent-inside/nestjs` when
  upgrading Core. Register your existing agent and MCP server with NestJS
  providers. See the [NestJS migration guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.3.0/docs/typescript/tool-migration.md#nestjs).

- Python can now serve typed reads over MCP Streamable HTTP with the optional
  `mcp` extra. Select the tools for each request and share them with chat.
  For writes, expose [versioned actions](https://github.com/rdlabo-dev/agent-inside/blob/v0.3.0/docs/python/mcp.md#offer-a-change)
  with a host-issued operation ID and journal. Keep approval in the app.

- All four npm packages require Node.js 22.0.0 or later and target ES2024.
- Python requires standard CPython 3.12+. Stable ABI wheels target Linux
  x86_64 and arm64, macOS arm64, and Windows x86_64.
- Read Python token counts and cost from `result.usage`. For example, replace
  `result.total_tokens` with `result.usage.total_tokens` and `result.cost` with
  `result.usage.cost`. When constructing a `Result`, pass one `Usage` object.
- Building the shared Rust runtime from source now requires Edition 2024.
  The packaged SDKs include the runtime.

[Compare changes](https://github.com/rdlabo-dev/agent-inside/compare/v0.2.0...v0.3.0)

## 0.2.0

### Ask before committing

Register an action once in a permission catalog. Give its preview a separate read grant to let people explore a change in chat or MCP. When both operations are available, the descriptions explain how to request the change directly. Use `previewOf()` for a standalone read or a custom name. [Preview and recovery](https://github.com/rdlabo-dev/agent-inside/pull/223) · [Catalog registration](https://github.com/rdlabo-dev/agent-inside/pull/224)

### Breaking changes

- Define local tools with Core `tool({ kind, ... })` for chat, structured plans and MCP. Direct AI SDK tool registration and the old definition helpers are removed. Catalog entries require every listed permission. See the [migration guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/tool-migration.md) and [#204](https://github.com/rdlabo-dev/agent-inside/pull/204).
- Actions must declare `approval`. Supply a preview for required or dynamic approval. A changed preview requires a fresh decision. Before deploying, drain old approvals, reconcile uncertain writes with their original keys and change `execution.version`. Keep conditional updates and idempotency in your service.
- Pass `model` when registering an agent directly in [TypeScript](https://github.com/rdlabo-dev/agent-inside/pull/211) or [Python](https://github.com/rdlabo-dev/agent-inside/pull/212). Close interrupted Python streams explicitly and handle settlement errors.
- Upgrade Core clients before enabling new approvals. The 0.1.0 client silently drops `changes`, `warnings` and `title`. Keep old clients on the old route until you verify the full approval display, even for untitled actions.
- MCP tool names must match `^[A-Za-z0-9._-]{1,128}$`, including generated preview names. Update callers and permission maps together.
- Check [reviewer routing](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/providers/chat-completions.md#migrating-independent-reviewers). The primary connection now handles classification even with a separate reviewer. The AI SDK entry still takes `provider`.
- Auth now requires matching Core as a peer. Keep NestJS and OpenTelemetry on the same release. Their exported APIs are unchanged.
- For [rolling upgrades](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/execution.md#rolling-upgrades), deploy readers that accept `previewVersion: 1` before enabling new writers. Route unresolved approvals and claims to the original runtime, including during rollback ([#217](https://github.com/rdlabo-dev/agent-inside/pull/217)).
- Workspace grants and delegated tokens now enforce resource restrictions. Review OAuth scopes, step-up handling and MCP tool results against the [updated authorization and MCP behavior](https://github.com/rdlabo-dev/agent-inside/pull/171).

### Installation and runtime

- Upgrade the `@agent-inside` npm packages you use together to 0.2.0. Core includes the Rust turn runtime as WebAssembly. JavaScript consumers need no Rust installation.
- Python wheels target CPython 3.12 on Linux x86_64 (manylinux) and macOS arm64. Install `agent-inside==0.2.0` in a clean environment and import `agent_inside`. The [Python guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.2.0/docs/python.md) covers the optional Chat Completions adapter and [versioned approval and write recovery](https://github.com/rdlabo-dev/agent-inside/pull/216). Keep unfinished Python actions on their original journal.
- Use [Chat Completions](https://github.com/rdlabo-dev/agent-inside/pull/195) directly for generation and review. Usage accounting preserves [cached tokens](https://github.com/rdlabo-dev/agent-inside/pull/207) across model operations. Write recovery retains the [approved budget scope](https://github.com/rdlabo-dev/agent-inside/pull/214).

[Compare v0.1.0 and v0.2.0](https://github.com/rdlabo-dev/agent-inside/compare/v0.1.0...v0.2.0)

## 0.1.0

This is the first stable npm release of Agent Inside. Define a tool once and use it in an in-app assistant and an MCP server.

### Choose your packages

- [Core](https://www.npmjs.com/package/@agent-inside/core/v/0.1.0) runs tools, streams replies, tracks usage and supports approval and recovery. Start with `npm install @agent-inside/core@0.1.0`. A custom provider needs neither AI SDK nor Zod.
- [MCP](https://www.npmjs.com/package/@agent-inside/mcp/v/0.1.0) serves shared tools over Streamable HTTP. [Auth](https://www.npmjs.com/package/@agent-inside/auth/v/0.1.0) adds personal access tokens and OAuth integration.
- [OpenTelemetry](https://www.npmjs.com/package/@agent-inside/otel/v/0.1.0) connects execution to your telemetry setup. [NestJS](https://www.npmjs.com/package/@agent-inside/nestjs/v/0.1.0) registers agents and MCP servers for dependency injection.

### Execution and adoption

- A user correction can redirect a lookup during review. Read review considers partial evidence and the meaning of supplied arguments. OpenAI Chat and Responses request a single local tool call when the runtime allows one per step.
- Auth supports configurable personal token lifetimes, including fractional days. The default choices remain 7, 30 and 90 days. The MySQL adapter can record last use and show recently expired personal tokens. History never extends access or changes OAuth lifetimes.
- The runtime returns action receipts directly. Keep permissions and checks for current business state in the host. Use durable execution keys when a write must survive a restart.
- Moving from a source preview or alpha build? Replace local archives with matching 0.1.0 packages. MCP, NestJS and OpenTelemetry require Core 0.1.0. Review [peer dependencies](https://github.com/rdlabo-dev/agent-inside/blob/v0.1.0/docs/README.md#compatibility-before-10) and test stored snapshots and pending approvals before switching traffic. Keep snapshots private and preserve them unchanged.
- The original Serverless NestJS example remains available under [examples/serverless-nestjs](https://github.com/rdlabo-dev/agent-inside/tree/v0.1.0/examples/serverless-nestjs).

[Getting started](https://github.com/rdlabo-dev/agent-inside/tree/v0.1.0#readme) · [Examples](https://github.com/rdlabo-dev/agent-inside/tree/v0.1.0/examples) · [Execution guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.1.0/docs/execution.md) · [Release PR](https://github.com/rdlabo-dev/agent-inside/pull/135) · [Read review](https://github.com/rdlabo-dev/agent-inside/pull/134)
