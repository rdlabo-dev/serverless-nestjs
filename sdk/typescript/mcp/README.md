# @agent-inside/mcp

Serve the same tools your app uses over MCP Streamable HTTP. The adapter uses
the [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
for the protocol and `@agent-inside/core/tools` for input validation, approval and result disclosure.
It runs without an AI SDK, agent, provider or conversation store.

```sh
npm install @agent-inside/core @agent-inside/mcp 'zod@^4.5.4'
```

## Connect a route

For MCP alone, install `@agent-inside/core`, `@agent-inside/mcp` and Zod as above.
Reuse just the [table lookup](https://github.com/rdlabo-dev/agent-inside/blob/main/README.md).
Import `tool` from `@agent-inside/core` and `z` from `zod`, then define `tools`
with your restaurant’s `venue`. Skip the model and chat setup.

```ts
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
app.all('/mcp', requireMcpAuth, (c) => {
  const principal = c.get('principal');
  return mcp.handle(c.req.raw, {
    context: {},
    allowedTools: principal.canViewTables ? ['tables'] : [],
  });
});
```

Your middleware authenticates the request and supplies the principal.
An empty list blocks both discovery and direct calls. The MCP client
can ask about availability without a separate chat agent on your server.

## Supply a service per request

For private stock counts, the request supplies the inventory service for
the authenticated tenant. Define the tool once for all tenants.

```ts
import { tool, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';

type Services = { inventory: { count(wine: string): Promise<number> } };
const tools = {
  inventory: tool({
    kind: ToolKind.Read,
    title: 'Check stock',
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

For built-in authentication, use [Agent Inside Auth](https://github.com/rdlabo-dev/agent-inside/blob/main/sdk/typescript/auth/README.md).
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
  content plus JSON text. See [wire behavior](#wire-behavior) for other values and compatibility.
- Set `approval` on every `ToolKind.Action`. Supply a read-only `preview` when approval
  is required or depends on the input. Without a matching [host approval](#host-approval),
  required actions return `confirmation_required`. A preview callback alone publishes no read.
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

Run [the offline example](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/typescript/mcp.mjs) with `npm run example:mcp` from the repository root.
The client is a development dependency used for examples and tests.

## Share a read with a screen

Return only fields the external client may see, for example `{ stock: 12 }`.
Register the original read with MCP. Use [`draftReply`](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/tools.md) in
the screen configuration to draft a reply from those fields. Returning
`fromEvidence(...)` through MCP produces a tool error and exposes no draft data.

## Display the server and its tools

Use the optional [MCP server information](https://modelcontextprotocol.io/specification/2026-07-28/schema#implementation)
fields on `createMcpServer` to identify the app. A client can display **Wine shop**
for the server and **Check stock** for its inventory tool. If you omit the
server title, clients can fall back to `name`. Omit unused fields.
Explicit `null` is valid only where the field type permits it, such as a
nullable structured tool result.

Set `title` once on the Core tool. Clients can display **Check stock** and
still call `inventory`. For optional MCP-specific metadata, use the existing
per-tool settings when creating the server.

```ts
const mcp = createMcpServer({
  name: 'inventory', version: '1.0.0',
  title: 'Wine shop',
  description: 'Manage wine inventory.',
  websiteUrl: 'https://shop.example/',
  icons: [{ src: 'https://shop.example/shop.png', sizes: ['48x48'] }],
  tools,
  annotations: {
    inventory: {
      openWorldHint: false,
      icons: [{ src: 'https://shop.example/stock.png', mimeType: 'image/png', sizes: ['48x48'] }],
      _meta: { 'shop.example/category': 'inventory' },
    },
  },
});
```

The adapter publishes `title`, `icons` and `_meta` on the tool definition in
`tools/list`. Only hints appear in the wire `annotations`. Use public JSON
values and trusted icon URLs. Keep credentials, user data and approval
evidence out of these fields. Tool results cannot set protocol metadata.

## Resources, prompts and completion

For an app with resources or prompts, add the official SDK to the app
(`npm install @modelcontextprotocol/server@^2.5.0`). Use the same installation
as the adapter. The optional `sdk` factory runs for each authorized HTTP
request, including discovery. Register only the resources and prompts this
caller can use. Check changing access again when reading private data.

```ts
import { McpServer, completable } from '@modelcontextprotocol/server';

const endpoint = createMcpServer({
  name: 'inventory', version: '1.0.0', tools,
  sdk(info, { context, allowedTools }) {
    const server = new McpServer(info, { instructions: 'Check current stock before ordering.' });
    if (allowedTools.includes('inventory')) {
      server.registerResource('stock', 'inventory://stock/red', { mimeType: 'text/plain' },
        async uri => ({ contents: [{ uri: uri.href, text: String(await context.inventory.count('red')) }] }));
      server.registerPrompt('check', {
        argsSchema: { wine: completable(z.string(), prefix => ['red', 'blue'].filter(s => s.startsWith(prefix))) },
      }, ({ wine }) => ({
        messages: [{ role: 'user', content: { type: 'text', text: 'Check stock for ' + wine } }],
      }));
    }
    return server;
  },
});
```

The factory receives the authorized context, effective permissions when
available and visible tool names. The example shares a public lookup with
one access policy. Define separate permissions for resources and prompts
when their audiences differ. The SDK supports URI templates, binary
resources, prompt arguments, completion, logging and multi-round input
requests. Use its request context for cancellation and client capabilities.
Validate URIs and enforce file access in the host. Encode binary data as
base64. Resource and prompt handlers own their disclosure and size limits.

Set `pageSize` to paginate the lists of tools, resources, resource templates
and prompts. This slices the current authorized list. Leave it unset for
an unpaged catalog or when supplying your own cursor logic through the SDK.
Treat response cursors as opaque.

## SDK transports and subscriptions

For stdio, persistent event delivery or a host-managed transport, use
`register` on a manual server. It returns the same official SDK instance.
Register a fresh instance before connecting it. Keep all application tools
in the portable catalog. The adapter owns `tools/list` and `tools/call`.

```ts
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';

const info = { name: 'inventory', version: '1.0.0' };
const app = createMcpServer({ ...info, tools });
const handler = createMcpHandler(({ authInfo }) => {
  const server = new McpServer(info);
  server.server.registerCapabilities({ tools: { listChanged: true } });
  return app.register(server, accessForVerifiedIdentity(authInfo));
});
```

Here `accessForVerifiedIdentity` is the host's grant lookup. Authenticate
and validate the Origin before calling `handler.fetch(request, { authInfo })`.
Give each audience its own handler or event bus. Use `handler.notify.toolsChanged()`,
`promptsChanged()`, `resourcesChanged()` and `resourceUpdated(uri)` for
authorized subscribers, then `handler.close()` at shutdown. Advertise only
the changes the host can publish. The request-local `endpoint.handle`
path has no shared change bus. For a long-lived connection, recheck mutable
permissions inside host handlers and close streams on revocation.

See the [stdio inventory server](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/typescript/mcp-stdio.mjs)
for a runnable example with resources, template completion, prompts and
tools. Launch it with `node examples/typescript/mcp-stdio.mjs` from an MCP client.

The SDK's `server.server.use` middleware can add public image or audio blocks,
resource links, embedded resources, content annotations and result `_meta`.
Call `next` once and preserve errors, input requests, structured output and
completed receipts. The host must validate and bound additions after the
adapter's projection. Never copy private handler output into response metadata.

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

## Wire behavior

Follow [MCP Tools 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
and [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).

**Server requirements.** Validate inputs and enforce access on each call.
Reuse a server instance across requests. Its default limit is 100 visible
tool calls per rolling second across callers, including calls in batches.
Set `maxCallsPerSecond` to a positive integer to match local capacity.
Excess calls return `isError` before validation, approval consumption or dispatch.
Apply tenant and account quotas at the gateway for distributed deployments.
A local counter cannot coordinate processes, isolates or recreated servers.
Only return intended public data from a Read. A host can use a stripping
output schema for field selection. The adapter bounds results, rejects
non-finite numbers and keeps private errors out of tool responses.

**Recommendations.** MCP registration requires case-sensitive names matching
`[A-Za-z0-9._-]{1,128}`. Rename incompatible keys before upgrading the MCP
adapter. List order follows registration.
Do not put secrets in tool descriptions, schema examples or output.

**HTTP routing.** By default, arguments stay in the body. To mirror a
public parameter into a header, use
`region: z.string().meta({ 'x-mcp-header': 'Region' })`. The client sends
`Mcp-Param-Region` alongside the argument. On MCP 2026-07-28 Streamable
HTTP the official SDK rejects missing or mismatched headers before dispatch.
Never annotate sensitive values. Proxies and logs can see headers.

Use only string, safe integer or boolean properties reachable through a
chain of object properties. Header names must be HTTP field-name tokens
and unique ignoring case. Invalid declarations fail at registration.
The SDK cannot register header mappings for tool names inherited from
`Object.prototype` (for example `constructor`). Stdio has no HTTP headers.

**Progress.** When requested by the client, each tool progress update
sends an increasing count and the public tool label. Screen details stay
private.

**Optional features.** JSON values including arrays, primitives and null
are returned as structured content with JSON text. Legacy clients receive
the SDK's object wrapper for non-object results and retain plain string text.
Define `outputSchema` on the portable tool once. The adapter publishes the
JSON output shape when available. The adapter checks the serialized JSON
against that schema. A mismatch returns a tool error for reads. A completed
action keeps its receipt with `outputOmitted: true` if the serialized result
does not match. Do not retry the write.
The SDK validators disagree on fractional `multipleOf` divisors, so the adapter
omits the advertised schema for those results while retaining server validation.
Whole multiples of a positive integer use the equivalent integer type.
Validation-only schemas, unrepresentable
transforms, guarded reads with alternative results and automatic paging may
omit it. Simple object action projections include the runtime status and
receipt-only alternatives for pending, omitted or uncertain results.
A private action return value is never a public output schema.

**App guarantees.** For 2026 clients advertising form elicitation, a pending
action can return `input_required` with an `elicitation/create` request.
Review and approve the exact change in the app. Accepting the form only asks
the host to check again. Declining or cancelling stops this attempt. Without
a matching receipt the action stays pending. Other clients receive
`confirmation_required`. Preview revisions, one-use approval and write
deduplication remain application responsibilities. No approval secret,
preview or private revision travels through the form.

## Bound tool results

Set `maxResultBytes` on the server (default 1 MiB, minimum 256).
The limit counts UTF-8 JSON for each tool result including both text and
structured data, excluding transport framing. Oversized reads ask for a
narrower query. Expose a cursor and page size on your Read tool and
authorize each page. Bound database work before serialization. A completed
Action retains its completed status with `outputOmitted: true`. Never
resubmit a write to retrieve additional details. Use a separate Read.

If execution throws after dispatch and the host supplied a business key,
Core calls the action's optional `reconcile` once with that key. A confirmed
commit returns `completed` with `outputOmitted: true`. A definitive
`not_executed` returns a tool error. Neither case repeats the write.
The host must authorize receipt access. Missing evidence, lookup failure
or an interrupted request can still leave the outcome uncertain.

For an uncertain outcome, check for `isError` and
`structuredContent.status === 'outcome_unknown'`. Check the business operation
before retrying, including when a connection drops without a response.
Approval failures before dispatch do not carry this status. Keep the claim
and key in durable app storage. For a repeat request, read the saved receipt
before issuing any new approval. When the outcome remains unclear, tell the
person “We could not confirm the booking. Check your reservations before
trying again.” Never infer non-execution from an absent or delayed receipt.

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
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/tool-migration.md).

### Explore a change

For a shared catalog, add `preview: { permissions: ['booking.view'] }`
to the `update` registration to expose `preview_update` separately.
For a custom name or a standalone read, derive `quote: previewOf(update)`
from the same action using `@agent-inside/core/tools`.
Give a viewer access only to the read.
It is a normal read with input and output schemas and a text fallback.
A client needs no custom mode or extension. The app must authorize access
to all displayed fields. Never put private identifiers in the summary.
Grant update separately after establishing intent. InputRequiredResult
on update asks the client to check an approval already made in the app.
A quote does not authorize anything.
