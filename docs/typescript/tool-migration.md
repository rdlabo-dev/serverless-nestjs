# Migrate to the unified tool contract

If you have conversations or pending approvals from 0.1.0, start with
the [upgrade order](#upgrade-order-from-010) before deploying new tools.

## Upgrade from 0.2.0

Upgrade the Agent Inside packages together and use Node.js 22 or later.
Update your [Core imports](#core-imports) and replace the [NestJS module](#nestjs)
if you use it.

Use the root `createAgent` for all model connections. If you imported it
from `@agent-inside/core/ai-sdk`, keep only the connection there and pass
`model: aiSdk(languageModel)`. Replace `createAgentHandler` with the
[request option](screen.md). Replace `createStructuredAgent({ provider, models, tools })`
from `/structured` with `createAgent({ model: provider, models, tools, replies: {} })`.
Move [reply settings](structured.md) into `replies`. Use `typeof agent` in
place of `StructuredAgent`. Replace `assistant.ask(question, signal)` with
`agent.run(question, { signal })` on the agent configured with `replies`.

Import `ToolKind` and `tool` from `@agent-inside/core`. Replace the TypeScript
literals `'read'`, `'action'` and `'proposal'` with `ToolKind.Read`,
`ToolKind.Action` and `ToolKind.Proposal`. The serialized values are unchanged.

Remove `handleAgent` and its callback. In your authenticated HTTP route, return
`(await agent.run(request, options)).toResponse()` for JSON or
`agent.runStreamed(request, options).toResponse()` for SSE. Keep permissions,
context and thread ownership in server-supplied options. See [HTTP](http.md)
for session updates and error handling.

Core applies [model review](api.md#model-review) and keeps required human approvals in place. Check nested
tool inputs for extra keys that Zod previously discarded. Declare accepted
fields explicitly and keep app-owned identifiers in context.

## Breaking changes from 0.1.0

Chat, structured plans and MCP now share one [tool contract](../tool-contract.md).
Choose an explicit approval policy for each action.

For direct registration, change `createAgent({ provider, tools })` to
`createAgent({ model: provider, tools })`. The existing provider instance
can be reused.

Upgrade the affected packages and application code together. There is no
deprecation period, compatibility adapter or intermediate package release.

**Before deployment**, inventory pending approvals and unsettled writes. A legacy confirmation stores a summary and a version. It cannot establish which changes and warnings a person reviewed. Follow the [cutover steps](#cut-over-persisted-operations) before starting new workers.

## Core imports

Import `tool`, `ToolKind`, `createToolCatalog` and shared types
from `@agent-inside/core`. Keep `bindTools` and `previewOf` in
`@agent-inside/core/tools`. Import `createAgent` and the shared budget, event, thread and usage types from the root. Handle `null` when the provider omits token counts.

Move `scopeGrant` from `@agent-inside/core/access` to `@agent-inside/core`.
Upgrade Auth and Core together. Auth uses the same Rust scope checks.

The root also exports `readAgentRequest`,
`AgentErrorCode`, `agentError` and `errorMessage`. Remove imports from
`/http` and `/errors`.

The experimental entry points and `/presentation` have been removed.
Use `defineProvider` with `createAgent({ model })` for a custom connection.
Import `DecisionProvider` and `StructuredTransport` from `/provider`.
Use [structured replies](structured.md) to supply data to your own renderer.
Low-level session control and the A2UI catalog have no public replacement.

## NestJS

Uninstall `@agent-inside/nestjs` when upgrading Core. Replace
`AgentInsideModule.forRoot(services)` with a NestJS provider using
`{ provide: INVENTORY_AGENT, useValue: services }`. For `forRootAsync`,
keep your existing factory and dependencies in the module's `providers` array:

```ts
{ provide: INVENTORY_AGENT, inject: [Inventory], useFactory: register }
```

Define `INVENTORY_AGENT` once with `Symbol('INVENTORY_AGENT')` and use
`@Inject(INVENTORY_AGENT)` in the controller. If you used `@InjectAgent()`
or `@InjectMcpServer()`, inject the services object and use its `agent`
or `mcp` property. Use a separate token for each named registration.
See the [inventory module](../../examples/typescript/serverless-nestjs/src/assistant/inventory.module.ts)
and [controller](../../examples/typescript/serverless-nestjs/src/assistant/inventory.controller.ts).

## Upgrade order from 0.1.0

1. Upgrade Core clients and event decoders **before enabling the new
   approval flow**, even if no action has a title. The 0.1.0 client keeps
   only the summary, interrupt ID and expiry. It silently discards
   `changes`, `warnings` and `title`. Verify the approval screen with a
   changed fee and a warning. Show both before enabling the decision
   buttons. Display `title` when present and use the tool name for calls
   and permissions. Keep old clients on the old route or disable approvals
   for them until they can show all material effects.
2. Update storage readers before new writers. They must understand
   `previewVersion: 1` and the budget scope of pending operations and claims.
   Follow [the cutover](#cut-over-persisted-operations) before changing tools.
3. Upgrade the npm packages together. Auth now needs the matching Core peer.
   OpenTelemetry keeps its existing API. Check any custom
   auth store and delegation code. Preserve resource restrictions, validate
   them against current membership and reject grants you cannot enforce.
   See [Auth](../../sdk/typescript/auth/README.md) for consent and OAuth step-up.
4. Check every MCP key against `^[A-Za-z0-9._-]{1,128}$`. Names are
   case-sensitive. Rename invalid keys in client calls, tool annotations
   and allowlists together. Include the eight characters of `preview_` in
   the limit. Keep old names on workers draining older operations.
   Reuse the MCP server across requests. Review the default limit of 100
   calls per second and [wire behavior](../../sdk/typescript/mcp/README.md#wire-behavior).
5. Verify where routing data may go. An independent reviewer now handles
   review only. Classification uses the primary connection. Move explicit
   classification to `defineProvider({ ...options, decide })` if a wrapper
   previously forced it. See [reviewer routing](providers/chat-completions.md#migrating-independent-reviewers).

## Replace the old APIs

| Previous API or pattern | Migration |
| --- | --- |
| AI SDK `tool()`, `@agent-inside/core/ai-sdk`'s `tool()`, raw SDK tools and `fromAiSdkTool()` | Define the handler again with `tool` from `@agent-inside/core`. Do not spread an SDK object into the definition. |
| `defineTool()`, `defineTerminalTool()` | Pass a named map of Core tools to `createAgent`. Move the name to the map key. Keep presentation and structured reply controls in the host. |
| `approvedAction(...).approve` | Spread the helper into a Core action. The helper consumes a trusted, single-use host receipt. Its low-level method is now named `consume`. |
| Implicit kind or handler-free write | Use `ToolKind.Read`, `ToolKind.Action` or `ToolKind.Proposal` from `@agent-inside/core`. Proposals have no handler and never execute. |
| `ServerTool`, SDK `ToolExecutionOptions` | Infer the registered tool type. Use `ToolContext<Services>` for reads, policy and preview, and `ActionContext<Services>` for writes. |
| `toolContext(options)`, `experimental_context`, `toolProgress(options)` | Use `options.context` and `await options.progress?.(stage, detail)`. Forward `options.abortSignal`. Use `options.toolCallId` for tracing. |
| SDK `messages` | Pass only the trusted facts the operation needs through application context. |
| `toAiSdkTools()` | Give the map directly to the agent. For a custom protocol adapter use `bindTools` from the tools subpath. |
| `needsApproval`, `approve()`, `Confirmation` | Choose an explicit `approval` policy and implement `preview` returning `ToolPreview`. Collect the person's decision in the host. |
| Tool permission maps | Define `enabled` on each tool. Return trusted context from the host. |
| `defineReads()`, `RegisterReads`, `ReadCatalog` | Share the same read map between the screen and MCP. |

Reply plans reject `branches` and `routes`. Each plan has one set of tools.

For [screen requests](screen.md#ground-an-answer-in-the-selected-record), load
the authorized record in the host and pass public fields as `ephemeral`.
Replace `request: { schema, prepare }` with `request: schema`. The schema must
produce a message and can include controls. Install `zod@^4.5.4` for screens.
`RequestAgent<Input, Context>` now takes the private service type as its
second parameter. Replace the old `RequestPlan` type with the inferred
result of `agent.plan(body, { context })`. A successful inspection exposes
only `message`, `data`, `tools` and `read`. Remove imports of `RequestContext`, `ImmediateReply` and
`immediateReply`. Pass private services as
`context` on each call. Move access checks, transcript projection and
immediate HTTP responses into the application. Put instructions on the agent.
Validate application limits in your schema.

Remove `review`, `recentCount` and `compaction` from agent and reply settings.
Core applies its review and history defaults. Move `modelHistory` into `storage`.
Remove `replies.dialogue`, `replies.maxAnswerLength`, `replies.unavailable`
and `replies.exhausted`. Handle error responses in the application.

Remove `constraints`, `localizedConstraints` and `acknowledgement`. For a reply
the application already knows, respond directly. Other replies go through
generation and review. Remove `required`, `directReads`, `classification`,
`hasPriorContext`, `needsReasoning`, `reasoningSignal` and `retryInstructions`
from agent settings. Core selects reads and manages retries. For a fixed
model requirement, supply the intended model on the connection.

Move `replies.threads` to `replies.storage.conversations` using the same
thread store. Remove `replies.visibleTurnIds`. If you pack your own memory,
exclude turns already present in the authorized dialogue before supplying it.

Screen agents reject `policies`, `lookup`, `guard`, `presentation`,
`onToolError`, `readInstructions` and `sharedData`. Use the existing application
input schema, authorization checks and business operation. All enabled reads
can be selected directly and share the turn's public `data` and `instructions`.

Remove imports of `guardReads`, `draftReply`, `formatReply`, `formatToolError`,
`ChatRead`, `DraftRead` and `FormattedRead`. Pass the application read directly.

Prefer `typeof stock` for a registered read. If you annotate `PortableRead`
directly, the second type argument is the complete result before paging.
The fourth now tracks output validation. Let `tool()` infer it.
`ScreenReply` names the default screen response.

A screen now uses the validated output of a read with `outputSchema` as
model evidence. Check the fields before upgrading, especially if a previous
formatter hid some of them. An existing screen reply without an output
schema still goes directly to the app. There is no per-tool formatting
or exception mapping layer.

Keep the previous version if the application depends on a shared guard,
a renderer outside the authorized catalog, separate evidence per topic,
or restricted fallback sources. Do not drop those checks during migration.

Keep the AI SDK model connection through `@agent-inside/core/ai-sdk`. Its provider-hosted tools cannot require SDK approval. Use a local action for operations that need runtime enforcement. Core tool definitions work without installing `ai`.

## Define each operation once

The inventory service below is bound to the authenticated tenant. Its write method checks the version and records the result under the supplied key atomically.

```ts
import {
  ToolKind, createToolCatalog, tool, type ActionContext, type ToolContext,
} from '@agent-inside/core';
import { z } from 'zod';

type Services = {
  canRead: boolean; canWrite: boolean;
  inventory: {
    get(sku: string): Promise<{ quantity: number; version: string }>;
    updateOnce(sku: string, quantity: number, version: string, key: string):
      Promise<{ quantity: number } | { status: 'version_conflict' }>;
  };
};

const item = z.strictObject({ sku: z.string().trim().min(1) });
const getStock = tool({
  kind: ToolKind.Read,
  enabled: (ctx: Services) => ctx.canRead,
  description: 'Look up current stock.',
  inputSchema: item,
  outputSchema: z.object({ quantity: z.number().int() }),
  async execute({ sku }, { context }: ToolContext<Services>) {
    const { quantity } = await context.inventory.get(sku);
    return { quantity };
  },
});

const updateStock = tool({
  kind: ToolKind.Action,
  enabled: (ctx: Services) => ctx.canWrite,
  description: 'Set stock for one item.',
  inputSchema: item.extend({ quantity: z.number().int().nonnegative() }),
  outputSchema: z.union([
    z.object({ quantity: z.int().nonnegative() }),
    z.object({ status: z.literal('version_conflict') }),
  ]),
  approval: 'required',
  async preview({ sku, quantity }, { context }: ToolContext<Services>) {
    const current = await context.inventory.get(sku);
    return {
      revision: current.version,
      summary: `Set ${sku} stock from ${current.quantity} to ${quantity}?`,
      changes: { quantity: { before: current.quantity, after: quantity } },
    };
  },
  execute({ sku, quantity }, { context, expectedVersion, idempotencyKey }: ActionContext<Services>) {
    if (!expectedVersion || !idempotencyKey) throw new Error('Missing write preconditions');
    return context.inventory.updateOnce(sku, quantity, expectedVersion, idempotencyKey);
  },
  toModelOutput: result => 'quantity' in result
    ? { quantity: result.quantity }
    : { status: result.status },
});

export const tools = createToolCatalog({
  getStock: { tool: getStock },
  updateStock: {
    tool: updateStock,
    preview: { enabled: (ctx: Services) => ctx.canRead },
  },
});
```

Use `{ getStock, updateStock }` directly unless you also want to publish the preview. Check record ownership in the service.

For an owner-bound catalog use `createToolCatalog(entries, { authorize })`. Keep `.access()`, `.tools` and `.read(originalRead, input, services)`. A scoped host receipt cannot satisfy an action's own `'required'` policy. Standalone and MCP calls cannot resume an agent interrupt. Route those decisions through the authenticated agent. For a host-managed MCP decision, supply `consumeApproval` on the authenticated request grant. See [host approval](../../sdk/typescript/mcp/README.md#host-approval).

### Choose who may explore a change

This example shares a forecast with inventory readers through
`preview_updateStock`. Remove the registration's `preview` grant if they
must not see the entire display. Keep the action's preview callback for approval.
Keep the write grants separate. Check ownership for both operations.
The framework supplements the descriptions when both are available.
No extra instruction or call to the preview is required before a change.

For a standalone read, a custom name or a read passed to `catalog.read`,
use `quote: previewOf(updateStock)` from `@agent-inside/core/tools` before
registration. Choose one approach per operation. A preview callback alone
keeps the forecast inside the approval flow.

Keep `paginate` on reads. For streamed results the final yield becomes the result, and an empty stream produces `undefined`. Validate the final read value with `outputSchema`. For actions, use `toModelOutput` to project public fields before output validation and `reply` for a public chat receipt.

## Review every old approval callback

- Review what `approve: () => true` actually meant. Choose `'not_required'` only when immediate execution is safe or a trusted layer enforces the decision. Preserve denial rules in authorization. Returning `'required'` requests confirmation and does not deny access.
- Both `'required'` and a function such as `approval: ({ quantity }) => quantity > 100 ? 'required' : 'not_required'` require a preview. A host can tighten policy with `execution.requireApproval`. Supply a preview for every action subject to that policy.
- If the model needs to review the proposed changes, set `execution.reviewPreview` to an async callback returning `'continue'` or `'stop'`. It receives display fields without the revision. Continuing still requires any human approval specified by policy.
- Keep previews side-effect free. Return at most 16 KiB of plain JSON with nonblank `revision` and `summary`, a `changes` object and optional string `warnings`. Each change contains `before`, `after` or both. Include fees, targets and other material facts. Never put secrets in display fields.
- Use the normalized arguments in `execute`. Enforce authorization and `expectedVersion` in the write transaction. Return `{ status: 'version_conflict' }` only when the operation had **no effect**. Persist the idempotency key and result in the business service. The runtime alone cannot guarantee exactly-once delivery to another system.

## Cut over persisted operations

1. Stop accepting new writes on the old deployment. Finish, decline or expire pending confirmations there. Reconcile claimed or uncertain writes against the business ledger with their original keys before retiring the old handlers. Preserve receipts and opaque storage records. Keep the original principal, tenant, budget account and business key. If a legacy claim key differs from the business key, reconcile manually.
2. Drain old workers. Change `execution.version` for this incompatible deployment. Never upgrade a pending record by inventing a preview or reusing its decision. If an old approval remains, request a fresh operation and decision after establishing that no write occurred.
3. Enable `execution: { interrupts: true, version: 'inventory-v2' }` with durable `storage.conversations` and a shared `withLock` across workers. Bind each request to the authenticated principal or trusted tenant and user scope. Refresh grants and services on resume.
4. Display the current summary, changes, warnings and expiry. Forward only `{ interruptId, approved }` from an explicit human decision. A changed preview can return another interruption with a new ID and the original expiry. Display it again. A model response cannot approve the operation.
5. Treat a disconnect after dispatch as an uncertain outcome. Check the ledger with `reconcile` and return `'completed'`, `'not_executed'` or `'unknown'`. Keep uncertain claims blocked. Never repeat a write to repair a missing receipt or output formatting failure.

During rollback, route unfinished operations to the runtime that created them.
If that worker is unavailable, retain the record and check the business ledger.
Never treat a failed lookup as a new request. See [rolling upgrades](execution.md#rolling-upgrades).

See the [confirmation and recovery guide](confirmation.md) and [offline approval example](../../examples/typescript/approval.mjs) for the full request and resume flow.
