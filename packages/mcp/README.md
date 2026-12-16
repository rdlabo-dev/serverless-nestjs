# @agent-inside/mcp

Serve the same tools your app uses over MCP Streamable HTTP. The adapter uses
the [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
for the protocol and `@agent-inside/core/tools` for input validation, approval and result disclosure.
It runs without an AI SDK, agent, provider or conversation store.

```sh
npm install @agent-inside/core @agent-inside/mcp 'zod@^4.5.4'
```

## Share a read with a screen

Return only fields the external client may see, for example `{ stock: 12 }`.
Register the original read with MCP. Use [`draftReply`](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/tools.md) in
the screen configuration to draft a reply from those fields. Returning
`fromEvidence(...)` through MCP produces a tool error and exposes no draft data.

## Connect a route

Define tools once. The request supplies the inventory service for the authenticated tenant.

```ts
import { tool, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

type Services = { inventory: { count(wine: string): Promise<number> } };
const tools = {
  inventory: tool({
    kind: ToolKind.Read,
    description: 'Count bottles by wine name.',
    inputSchema: z.strictObject({ wine: z.string().trim().min(1) }),
    execute: async ({ wine }, { context }: ToolContext<Services>) => ({
      wine,
      bottles: await context.inventory.count(wine),
    }),
  }),
};

const mcp = createMcpServer({ name: 'inventory', version: '1.0.0', tools });
```

For built-in authentication, use [Agent Inside Auth](https://github.com/rdlabo-dev/agent-inside/blob/main/packages/auth/README.md).
Use `createToolCatalog({ inventory: { tool: tools.inventory, permissions: ['inventory.read'] } })`
to declare the permissions required for the authenticated inventory lookup.
With `createMcpServer({ name, version, tools, auth })`, pass only the raw Request
to `mcp.handle(request)`. The authenticator supplies the context and effective business permissions.
Every permission declared by a tool must be present. A trusted adapter can also
supply `{ context, permissions }` directly to a server configured without auth.
Use `McpServerOptions<typeof tools>` for manual grants or
`AuthenticatedMcpServerOptions<typeof tools>` for bearer authentication.
In a mixed catalog, `allowedTools` selects only unmarked names and
`permissions` selects only protected tools. A request uses one grant mode.

For the manual example above with no permission declarations, authenticate each request and derive the grant list and services
from the verified identity. The names below refer to application middleware and services.

```ts
app.all('/mcp', requireMcpAuth, (c) => {
  const principal = c.get('principal');
  return mcp.handle(c.req.raw, {
    context: { inventory: inventoryFor(principal) },
    allowedTools: principal.canReadStock ? ['inventory'] : [],
  });
});
```

- Reuse the server. Each `handle` call captures its own context and snapshots the required
  `allowedTools` list. An empty list exposes nothing. Both discovery and execution check
  [current permissions](https://modelcontextprotocol.io/specification/2026-07-28/server/tools).
  A hidden name and an unknown name produce the same protocol error.
- Authenticate before handing over the unread request. Enforce trusted hosts in your web
  server or reverse proxy. Browser requests with an Origin header require an exact
  `allowedOrigins` match, e.g. `allowedOrigins: ['https://app.example.com']`.
  Clients without that header still need authentication. Configure CORS in your app.
- Use `ToolKind.Read` for queries. Return only public fields. Objects become structured
  content plus JSON text. Strings are plain text. Other JSON values become JSON text.
- Set `approval` on every `ToolKind.Action`. Supply a read-only `preview` when approval
  is required or depends on the input. Without a matching [host approval](#host-approval),
  required actions return `confirmation_required`. The server adds no preview tool.
  Successful writes return `completed`
  and only fields selected by `toModelOutput`.
  `ToolKind.Proposal` returns `proposed` without executing a write.
- The adapter sets `readOnlyHint` for reads and proposals and clears it for actions.
  Supply other hints only when known, e.g.
  `annotations: { inventory: { openWorldHint: false } }`.
  Hints never grant permission.
- Invalid input produces `isError: true` with the affected top-level field names where available.
  Execution errors stay private. Pass the tool's `abortSignal` to cancellable work.
  Cancellation cannot undo a completed write.

Run [the offline example](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/mcp.mjs) with `npm run example:mcp` from the repository root.
The client is a development dependency used for examples and tests.

## Host approval

If your host already collects human decisions, attach `consumeApproval` to the
trusted access grant for this request. For bearer authentication return it from
`auth.authenticate(request)` alongside `context` and `permissions`. For manual
authorization pass it to `handle` with the grant derived from the signed-in session.

```ts
return mcp.handle(request, {
  context,
  permissions,
  async consumeApproval(name, input, preview) {
    return approvals.consumeOnce({
      tenantId: principal.tenantId,
      userId: principal.userId,
      name, input, preview,
    });
  },
});
```

The host receives the tool name, normalized arguments and full validated preview.
Without a decision, save the target for the trusted approval UI and return
`undefined`. After the person approves, issue the same call again. Atomically
consume one unexpired approval matching that user, tenant, operation version,
name, arguments and complete preview, including the revision, changes and warnings.
Return its nonempty business idempotency key only on an exact match. Never accept
an approval flag, key or identity from tool arguments. Keep the decision and key
out of model-visible results.

Core recomputes the preview after consumption. A change requires fresh approval.
Bearer authentication is repeated before dispatch. Ensure every authentication
of the same request resolves the same principal and tenant, and reject revoked
credentials. Manual hosts must refresh access themselves. Recheck ownership and
permissions in the business transaction, enforce `expectedVersion`, and deduplicate
writes using `idempotencyKey`. Reconcile uncertain outcomes before retrying.

## Bound tool results

Set `maxResultBytes` on the server (default 1 MiB, minimum 256).
The limit counts UTF-8 JSON for each tool result including both text and
structured data, excluding transport framing. Oversized reads ask for a
narrower query. Expose a cursor and page size on your Read tool and
authorize each page. Bound database work before serialization. A completed
Action retains its completed status with `outputOmitted: true`. Never
resubmit a write to retrieve additional details. Use a separate Read.

If an action throws after dispatch, check for `isError` and
`structuredContent.status === 'outcome_unknown'`. Check the business operation
before retrying, including when a connection drops without a response.
Approval failures before dispatch do not carry this status.

## Explain what a connection can do

For a personal app, keep using the ordinary catalog and `tools/list`. No resource
model or extra discovery tool is required.

If a connection can delegate only part of a user's access, set
`grantedScopes: context => context.grants` on `createToolCatalog`. Return the
current list of effective scopes, or explicitly return `null` for a trusted
session without delegation limits. An empty list is a restricted connection.
On each scoped catalog entry alongside `tool` and `permissions`, define `scopes: ['projects.read', 'expenses.submit']` to require
both. Use `scopes: []` for an operation shared with every restricted connection.
Omitting the field keeps the tool out of restricted sessions. Existing visibility,
target authorization and approval checks still apply.

For a host-provided read such as `getAccess`, use
`catalog.inspect(context, canApprove)` with the current membership and approval
availability. Each decision includes the rule, host visibility, missing scopes
(null for an undelegated operation), approval availability and final discovery
decision. Return only the information the caller may see. Never return raw
inspection results or treat them as authorization to perform a write.
For example, check an expense limit in `authorize` even if the submit tool is
visible. This check runs again after approval.

For standard Workspace delegation, opt into
`defaultScopes: { read: ['workspace.read'], action: ['workspace.write'] }`
alongside `grantedScopes`. This also delegates future tools by kind. Explicit
tool scopes replace the default. Leave defaults unset for a closed catalog.

The Workspace OAuth handler can challenge a denied tool call when the host
opts into step-up. Mixed tool batches retain their individual results. Hidden operations otherwise return the same unknown-tool
error as an unregistered name. A failure after dispatch remains an unknown
outcome. Check the operation status before retrying.

## Upgrading tools

Use the same portable tool definitions as chat. A host can consume an exact approval on the authenticated request.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/tool-migration.md).
