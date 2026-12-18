# Migrate to the unified tool contract

If you have conversations or pending approvals from 0.1.0, start with
the [upgrade order](#upgrade-order-from-010) before deploying new tools.

## Upgrade from 0.2.0

Upgrade the Agent Inside packages together and use Node.js 22 or later.
Update your [Core imports](#core-imports) and replace the [NestJS module](#nestjs)
if you use it.

Use the root `createAgent` for all model connections. If you imported it
from `@agent-inside/core/ai-sdk`, keep only the connection there and pass
`model: aiSdk(languageModel)`. Replace `createAgentHandler` and `createStructuredAgent`
with `createAgent({ model, tools })`. Use `typeof agent` for the result.
Replace `assistant.ask(question, signal)` with `agent.run(question, { signal })`.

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

Chat, typed replies and MCP now share one [tool contract](../tool-contract.md).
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
5. Verify where routing data may go. Keep model tiers and review
   routing on the [connection](providers/chat-completions.md#migrating-independent-reviewers).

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

Remove `request`, `prepare`, `replies` and `agent.plan()`. Validate custom
bodies and handle immediate responses in the host. Use the [tool catalog](tools.md)
for direct reads. Pass private services as `context` and public turn data
as `ephemeral`. Use [run output](structured.md) for typed replies and
[screen proposals](screen.md). Replace `RequestAgent` with `typeof agent`.

Keep only `model` and `tools` on `createAgent`. Old keys are rejected even when undefined.

| Former option | Where it goes |
| --- | --- |
| `auth` | Pass [scope and context](http.md#per-user-tool-permissions) on the server. Keep bearer authentication on MCP. |
| `storage`, `execution` | Use the handle returned by `agent.threads({ conversations, artifacts }, execution)`. |
| `budget`, `limits` | Pass [per-user allowances](usage.md#per-user-allowances) on every invocation. Move `storage.usage` to `budget.store`. |
| `instructions`, `onEvent` | Pass them on each invocation, including continuations. |
| `rates`, `modelInputBytes` | Set them alongside `modelHistory` on the model connection. |
| `maxToolOutputBytes` | Set `limits.maxToolOutputBytes` per run. |

Before switching ownership keys, settle pending writes with the original handlers.
Start new threads under the new scope. Migrate an unnamed balance to a stable
named account with the settled `usedTokens` for its period before accepting new runs.
Versioned threads infer interrupts from portable actions. Remove the interrupts flag.
Enable checkpoints explicitly to retain intermediate results.

Pass `calendar.timeZone` per run. Move `models` and `reviewer` to the connection.
Remove `contextBytes` and `recall`. Use application search for selected facts.
Core handles review, history packing and retries.

Remove imports of `guardReads`, `draftReply`, `formatReply`, `formatToolError`,
`ChatRead`, `DraftRead` and `FormattedRead`. Pass the application read directly.

Prefer `typeof stock` for a registered read. If you annotate `PortableRead`
directly, the second type argument is the complete result before paging.
Remove the fourth type argument. Let `tool()` infer the result.
Remove `screenReply`, `replyTools` and `fromEvidence`. Return public data
from reads and select the reply schema on the run. Use `RunResult` for
the outcome and `agent.startThread()` for a conversation.
Replace `ScreenReply` with the inferred output of your screen schema.

Authenticate callers and reject missing shop access in the host before
calling the agent. Omitting `context` does not disable every read. Check
availability with `enabled` and enforce record access in the service.

Read results can reach the model even without an `outputSchema`. Return
only public evidence. Check fields previously hidden by a formatter and
keep private UI data in the application.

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

For an owner-bound catalog use `createToolCatalog(entries, { authorize })`. [Bind the catalog tools](tools.md#share-a-catalog-across-requests) for direct calls. Follow cursors for paged reads. Declare delegated scopes on each entry. Use `Object.keys(catalog.tools)` for registered names. A scoped host receipt cannot satisfy an action's own `'required'` policy. Standalone and MCP calls cannot resume an agent interrupt. Route those decisions through the authenticated agent. For a host-managed MCP decision, supply `consumeApproval` on the authenticated request grant. See [host approval](../../sdk/typescript/mcp/README.md#host-approval).

### Choose who may explore a change

This example shares a forecast with inventory readers through
`preview_updateStock`. Remove the registration's `preview` grant if they
must not see the entire display. Keep the action's preview callback for approval.
Keep the write grants separate. Check ownership for both operations.
The framework supplements the descriptions when both are available.
No extra instruction or call to the preview is required before a change.

For a standalone read or a custom name,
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
3. Use `agent.threads({ conversations }, { version: 'inventory-v2' })` with durable `storage.conversations` and a shared `withLock` across workers. Bind each request to the trusted tenant and user scope. Refresh grants and services on resume.
4. Display the current summary, changes, warnings and expiry. Forward only `{ interruptId, approved }` from an explicit human decision. A changed preview can return another interruption with a new ID and the original expiry. Display it again. A model response cannot approve the operation.
5. Treat a disconnect after dispatch as an uncertain outcome. Check the ledger with `reconcile` and return `'completed'`, `'not_executed'` or `'unknown'`. Keep uncertain claims blocked. Never repeat a write to repair a missing receipt or output formatting failure.

During rollback, route unfinished operations to the runtime that created them.
If that worker is unavailable, retain the record and check the business ledger.
Never treat a failed lookup as a new request. See [rolling upgrades](execution.md#rolling-upgrades).

See the [confirmation and recovery guide](confirmation.md) and [offline approval example](../../examples/typescript/approval.mjs) for the full request and resume flow.
