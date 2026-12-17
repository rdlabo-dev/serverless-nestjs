# @agent-inside/auth

A staff member who can check stock in your app should see the same count
in an authorized MCP client. Granting that lookup needn’t grant a write.

Use the same business permissions for an in-app agent, a personal token and an
external OAuth client. The host authenticates the user, verifies the selected
tenant and scope, and supplies a fresh set of services and permissions.

Authentication uses the matching version of Core for shared Rust access
decisions. Install `@agent-inside/auth` with `@agent-inside/core`. For the
shared chat and MCP example, include the MCP adapter too.

```sh
npm install @agent-inside/auth @agent-inside/core @agent-inside/mcp 'zod@^4.5.4'
```

## Choose an authentication boundary

| Use case | Required options in addition to `authorize` | Result |
| --- | --- | --- |
| In-app session | None | `Auth` |
| Personal tokens | `resource`, `storage` | `ResourceAuth` with `tokens` |
| OAuth | `resource`, `oauth` | `ResourceAuth` |
| Both | `resource`, `storage`, `oauth` | `ResourceAuth` with `tokens` |

Use the exact HTTPS MCP endpoint for `resource`. Only the last configuration
accepts `activeScopes` for delegation. TypeScript checks the combinations,
and the same constraints apply to JavaScript callers at setup.

## Define your policy

The TypeScript example uses your application's `./app` module for membership,
inventory, model access and storage. See the [offline example](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/typescript/shared.mjs) for a working local setup.

```ts
import { createToolCatalog, tool, definePermissions, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { createAuth, type Principal } from '@agent-inside/auth';
import { z } from 'zod';
import { membership, inventoryFor, provider, storage, oauth, activeScopes } from './app';

const Permission = { InventoryRead: 'inventory.read', IssueTokens: 'tokens.issue' } as const;
const permissions = definePermissions(Permission);

type Services = { inventory: ReturnType<typeof inventoryFor> };
const stock = tool({
  kind: ToolKind.Read,
  description: 'Get the current stock for a SKU',
  inputSchema: z.object({ sku: z.string() }),
  async execute({ sku }, { context }: ToolContext<Services>) {
    return { sku, count: await context.inventory.count(sku) };
  },
});
const tools = createToolCatalog({
  stock: { tool: stock, permissions: [Permission.InventoryRead] },
});

async function authorize(principal: Principal) {
  const member = await membership(principal);
  if (!member) return null;
  return {
    context: { inventory: inventoryFor(member) },
    permissions: member.permissions.filter(permissions.isPermission),
    accessVersion: member.accessVersion,
    credentialVersion: member.membershipId,
  };
}
```

Use your existing string enum or an `as const` map. `createToolCatalog` requires
at least one permission per tool. The authenticated agent and MCP server check
each name against the configured permission vocabulary at registration.
Let TypeScript infer the service and permission types. Supplying only the
service type as in `createAuth<Services>` leaves grant names typed as `string`.
Pass `permissions` to `createAuth` or `createWorkersOAuthProvider` to check
the grants returned by `authorize` against the same names. Use
`permissions.isPermission` to narrow database strings. Unknown grants are
discarded at runtime. Declaring a permission never grants it to a caller.
OAuth scopes remain strings on the wire.
`createAuth` resolves the credential version once. Custom `AgentAuth` adapters
must supply both versions in the resolved access object.

For in-app use alone, `createAuth({ permissions, authorize })` is sufficient. Every protected
tool declares at least one permission. All listed permissions are required.
Multiple tools may require the same permission. The names of the tools are
independent of the scopes. Keep business checks in the service, including row
ownership, current permissions at write time and Action approval.

### Share one policy across chat and MCP

For both entry points, use the same resource-enabled auth object. Here
`storage` is a [personal token store](#personal-tokens-and-existing-oauth-servers).
The [offline example](https://github.com/rdlabo-dev/agent-inside/blob/main/examples/typescript/shared.mjs) includes a local implementation.

```ts
import { createAgent } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';

const resource = 'https://shop.example/mcp';
const auth = createAuth({ permissions, authorize, resource, storage });
const agent = createAgent({ model, tools, auth });
const mcp = createMcpServer({ name: 'inventory', version: '1.0.0', tools, auth });
```

### In-app conversations

```ts
import { createAgent } from '@agent-inside/core';
const agent = createAgent({ model, tools, auth: createAuth({ permissions, authorize }) });
const principal = { userId: user.id, tenantId: tenant.id, scopeId: project.id };
const budget = { limitTokens, accountId: tenant.id };
const turn = await agent.run(message, { principal, threadId, budget });
const thread = agent.resumeThread(turn.threadId, { principal });
await thread.run('How many would remain after selling two?', { budget });
```

Supply a per-run budget on each call, including resumed threads.
Use a trusted server session to select the principal. Use `scopeId: null` only
for intentional tenant-wide access. Reject an unknown tenant, scope or membership.
Never substitute a currently selected scope for the one in a grant.

A thread binds the principal. Each turn resolves membership after obtaining the
thread lock. History, including compacted summaries, is partitioned by principal,
permissions, tool list, `credentialVersion` and `accessVersion`. Change
`accessVersion` whenever visibility changes within a membership. A new
membership with a fresh `credentialVersion` may restart its local access
counter. When using a single version, never reuse it after re-enrollment.
A role name alone cannot distinguish these events.
A changed partition at turn start returns `thread_not_found`. Start a fresh conversation.
Chat calls `authorize` again before tool execution and after a write is
approved and claimed. If access expires or the partition changes during the
turn, the operation stops with `forbidden`. Keep `authorize` safe to call
repeatedly and concurrently. The original services remain scoped to the turn.
Old records remain subject to the host's retention policy.

A per-run budget defaults to the tenant and user across scopes and membership
versions. Set a stable `budget.accountId` for another billing unit. Use shared
transactional storage for shared balances. A startup budget remains shared.

## Personal tokens and existing OAuth servers

```ts
import { createMcpServer } from '@agent-inside/mcp';
const auth = createAuth({ permissions, resource: 'https://shop.example/mcp', storage, oauth, activeScopes, authorize });
const mcp = createMcpServer({ name: 'inventory', version: '1', tools, auth });
app.all('/mcp', c => mcp.handle(c.req.raw));
app.get('/.well-known/oauth-protected-resource/mcp', () => auth.metadata());
app.post('/mcp/tokens', c => auth.issueToken(c.req.raw));
```

Use a durable, unique `credentialVersion` per membership. Rotate it on removal
and re-enrollment. A separate version lets routine role changes preserve credentials.
If omitted, it defaults to `accessVersion`. Never reuse an old version.
Bind it at OAuth consent and preserve it through refresh. Never reconstruct it
from current membership when verifying a bearer. Unversioned tokens are rejected.

Each request intersects the credential scopes with current permissions.
Use a durable `TokenStore` with get, put, delete and list for PATs. Ensure
read-after-delete consistency when immediate revocation is required. Store the
whole record, including its parent grant. Only the secret digest is persisted.

- For personal tokens alone, omit OAuth, discovery and the issuance route.
  Protect the following management methods with login and CSRF protection.
  Derive the principal from the authenticated session. Issuance requires
  `tokens.issue` and every requested permission.
- For an existing OAuth issuer, supply `oauth: { issuer, verify }`. Use its SDK
  in `verify(token, resource)` to verify issuer, signature, audience and lifetime.
  Return `{ principal, credentialVersion, scopes, clientId, grantId, expiresAt }` from verified
  claims or null. Use canonical IDs across login methods. Mount the public
  metadata route at `auth.metadataUrl`. The issuer manages consent and refresh.

```ts
const { id, secret } = await auth.tokens.issue({
  principal, scopes: [Permission.InventoryRead], label: 'Warehouse', expiresAt: Date.now() + 3600000,
});
const connected = await auth.tokens.list(principal);
await auth.tokens.revoke(principal, id);
```

Show the secret once and send it as a Bearer credential. The prefix `ai_pat_`
is reserved when PAT storage is enabled.

### Issue a PAT from an OAuth access token

Enable this optional application endpoint only for clients that need it.
Send a Bearer access token to `POST /mcp/tokens` with this JSON shape.
Use Unix milliseconds for expiry timestamps. A directly issued personal token may explicitly set `expiresAt: null` to remain valid until revoked or access is lost. OAuth delegation always requires a finite expiry within the parent grant.

Use the lifetimes returned by the management endpoint. The standard choices are 7, 30 or 90 days (default 90). The additional `'never'` option requires `allowNonExpiringTokens: true` on the workspace server. Stores must keep null expiry records until removed.

```ts
const body = { label: 'Stock reader', scopes: [Permission.InventoryRead], expiresAt: Date.now() + 60000 };
```

The server derives the principal and parent from the verified OAuth grant.
It requires explicit `tokens.issue` consent, current application permission
and a live grant. The child cannot include `tokens.issue`, gain additional
permissions or outlive the issuing access token. Success returns HTTP 201
with `{ id, secret }` and `Cache-Control: no-store`. Keep credentials out of
prompts, tool calls and logs. PATs cannot issue other PATs.

For an external issuer, implement `activeScopes({ principal, clientId, grantId })`
against the issuer's live grant record. Verify all three identifiers and
return current scopes or null after disconnection. This runs at issuance and
on every use. Revoking a parent grant invalidates its children. Revoking a
single access token may leave the underlying grant active. If the issuer cannot
verify live grants, leave delegation disabled.

## Cloudflare Workers

Install `@cloudflare/workers-oauth-provider@^1.4.2`, bind `OAUTH_KV` and use
Workers types. The `/cloudflare` entry point imports the
[official provider](https://github.com/cloudflare/workers-oauth-provider)
directly. The `/workspace` handler loads it on demand.

```ts
import { createWorkersOAuthProvider, workersGrant } from '@agent-inside/auth/cloudflare';

const server = createMcpServer({ name: 'inventory', version: '1', tools });
export default createWorkersOAuthProvider({
  mcp: server,
  resourceMetadata: { resource: 'https://shop.example/mcp' },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  scopesSupported: [Permission.InventoryRead, Permission.IssueTokens],
  defaultHandler: loginAndConsent,
  storage: env => tokenStore(env),
  permissions,
  authorize,
});
```

Workers OAuth owns authentication on this path. Pass a server created without
`auth` so the Worker can supply the verified permissions. The adapter rejects
a server with its own bearer verifier at setup.

List available scopes in `scopesSupported`. Only `requiredScopes` applies to
every request. Leave `tokens.issue` optional when accepting PATs.
The deprecated `resourceMetadata.scopes_supported` is rejected.

In the host's authorization handler, use the provider's consent helpers, verify
the session and selected membership, protect the form against CSRF and display
the requested scopes. After explicit consent, complete the authorized request
with a fresh grant link. Only grant scopes requested by the client and approved
by the user and application.

```ts
const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
  request: approvedRequest,
  ...workersGrant(principal, member.membershipId),
  scope: approvedScopes,
});
```

For a restricted grant, pass the validated selection as the third argument to
`workersGrant(principal, member.membershipId, restriction)`. The host must check
the selection against the current membership and approved scopes before issuance.
Omitting it creates a grant without a selection. Use only non-sensitive identifiers
because the selection also appears in grant metadata.

The provider owns discovery, code exchange, refresh and revocation. The adapter
uses its verified identity and protected grant properties. With `storage` it
also serves `POST /mcp/tokens` and checks the linked grant through the provider
on each PAT use. Include every configured `requiredScopes` entry in the requested
PAT scopes. The adapter rejects an incomplete grant before storing a token. Omit `storage` for OAuth alone. Account for the consistency of
the backing stores and recheck sensitive writes at the business API.

The [workerd integration test](https://github.com/rdlabo-dev/agent-inside/blob/main/sdk/typescript/auth/test/cloudflare.test.mjs) uses a local client,
PKCE, refresh and revocation. Its fixture simulates consent and must never be deployed.

## A workspace on Cloudflare Workers

Use `@agent-inside/auth/workspace` in a Cloudflare Worker with a KV binding,
a workspace store and `@cloudflare/workers-oauth-provider@^1.4.2` installed.
The handler's public types reference the Workers globals `KVNamespace` and
`ExecutionContext`. Include your generated Workers declarations or install
`@cloudflare/workers-types` as a dev dependency and include it in
`compilerOptions.types` in the Worker project. Browser code can import
`@agent-inside/auth/client` without either dependency.

Use HTTPS for the resource and consent page. Keep the authenticated management
path separate from the public routes. For example, in Hono:

```ts
import { createWorkspaceHandler } from '@agent-inside/auth/workspace';

const workspace = createWorkspaceHandler({
  resource: 'https://api.example.org/mcp/workspace',
  managementPath: '/user/mcp',
  consentPage: 'https://app.example.org/connect',
  mcp: createMcpServer({name: 'shop', version: '1', catalog}),
});

app.on('ALL', workspace.paths, c => workspace.handle(c.req.raw, runtime(c)));
app.on(['GET', 'POST'], workspace.managementPath, requireLogin, c =>
  workspace.handle(c.req.raw, {...runtime(c), principal: c.get('principal')}),
);
```

Return `{ kv, executionCtx, store, authorize }` from your request-local `runtime(c)`.
Pass the original Workers context through unchanged, for example `executionCtx: c.executionCtx`
in Hono. The router may expose a narrower type. Copying the object can lose native method bindings.
Use the server-authenticated principal only on the management route. The handler
ignores it on public routes, where OAuth and personal tokens identify the caller.
Return `{ context, permissions, credentialVersion }` from `authorize`.
Change the credential version when a membership ends. Current roles belong
in the request context. The server hides actions on read-only connections.

### Manage connections in a browser

Create one client per management view. The host supplies login, display, and clipboard access.

```ts
import { createWorkspaceClient } from '@agent-inside/auth/client';

const workspace = createWorkspaceClient({
  url: '/user/mcp',
  authenticate: () => auth.currentSession(),
  isCurrent: user => auth.currentUser === user,
  watch: (user, close) => auth.subscribe(current => {
    if (current !== user) close();
  }),
  headers: user => user.headers(),
  writeClipboard: value => navigator.clipboard.writeText(value),
  onChange: render,
});

await workspace.open(location.hash);
```

Use `state.connections.endpoint` for setup and `workspace.copyUrl()` for the copy button.
Render `connections.items` by kind, then pass the selected object to `workspace.revoke(item)`.
Use `workspace.approve(item)` and `workspace.decline(item)` for pending requests.
Objects from a previous login or refresh are ignored. For consent, navigate to the URL
returned by `workspace.decide(allow)`. Call `workspace.close()` when leaving the view.

Offer issuance only when `connections.tokenOptions` is present. Use
`await workspace.withIssuer(issuer => showDialog(issuer))`, where the dialog promise
settles **on dismissal**. Start with `issuer.options.defaults`, show only the provided
lifetimes, and offer writes only when `canWrite` is true. Submit with `issuer.issue(form)`.
Use `issuer.subscribe(renderDialog)` to observe the one-time secret only inside this dialog. A null value means the dialog must close. Use `issuer.copy()` to copy the secret and `issuer.canDismiss(done)` to guard dismissal.
Wire `watch` to invalidate the login immediately on sign-out or account change. Keep state in memory.
Closing the dialog clears the secret before refreshing the list. If `uncertain` is true,
show a notice to check the list and revoke any inaccessible token. Never retry issuance automatically.
The client submits once per dialog. The management endpoint requires a fresh UUID
`requestId` per issue operation and reserves it for 24 hours before minting. Replaying it
returns HTTP 409 even after revocation. The reservation contains no secret.
Use `refresh()` to retry a failed connection list and `open(fragment)` to restart authentication.
 The server checks current permissions again.

The first request for a change creates a pending
item. After approval, repeat the operation on the same connection within the
original window. Use plain JSON values after validation. Nonfinite numbers,
negative zero, sparse arrays, class instances and hidden fields are rejected
before storing or consuming approval. JSON object key order can change. The values and array order
must match. Refreshing an OAuth token keeps its grant. A different grant or
personal token cannot consume the receipt.

Store live records on the primary database. Enforce unique keys and atomic
conditional approval and deletion. `decline` must atomically delete only a pending, unapproved action. Use the returned receipt ID as an idempotency
key in the business transaction. Approval alone never performs the write.

### MySQL 8 storage

`@agent-inside/auth/mysql` exports `createMysqlWorkspaceStore`. Supply a binding SQL tag,
a trusted table identifier, a primary executor and an atomic transaction callback.
The executor returns the full mysql2 result tuple. For example, with Drizzle:

```ts
import { sql } from 'drizzle-orm';
import { createMysqlWorkspaceStore } from '@agent-inside/auth/mysql';

const store = createMysqlWorkspaceStore({
  sql: sql<unknown>,
  table: accessTable,
  execute: statement => db.execute(statement),
  transaction: work => db.transaction(tx => work(statement => tx.execute(statement))),
});
```

Use an InnoDB table with unique `record_key` (80 characters) and `id` (64 characters),
`user_id` matching your principal IDs, `expires_at BIGINT UNSIGNED`, `approved BOOLEAN DEFAULT FALSE`
and `data JSON`. All columns are required. Index `(user_id, expires_at)` and `expires_at`.
Use case-sensitive identifiers and strict SQL mode. Non-expiring tokens retain a null expiry in JSON.

### Personal token lifetimes and recent activity

For workspace management, pass `tokenDurations: { days: [0.5, 1, 7], defaultDays: 7 }`
to offer twelve hours, one day and one week. Non-expiring credentials still
require `allowNonExpiringTokens: true`. OAuth token lifetimes are independent.
Durations must be positive, resolve to whole milliseconds and produce a valid expiry date.
The default policy offers seven, thirty and ninety days and selects ninety.

With the MySQL adapter, set `tokenHistoryMs` to a positive duration to record
the start time of the latest personal token request that returned HTTP 2xx.
Recording runs in the background with Workers `waitUntil` and is best effort. The same option lets the owner see
recently expired personal tokens in the management view. Authentication
and normal storage reads always exclude expired records. The history window
does not extend access. Revoking a live token removes its record immediately. Reissue
by creating a new token with a new secret, without copying write access.

For custom stores, keep `get` and `list(owner)` limited to live records.
Only `list(owner, true)` may include recently expired personal tokens.
An optional `recordTokenUse(id, at)` receives the token ID and a Unix timestamp
in milliseconds. Preserve the latest timestamp if requests finish out of order.

### Narrow a workspace connection

Set `restrictions.choices(context)` to return the signed-in user's choices and
`restrictions.apply(context, restriction, scopes)` to validate the selected
string and return a **new, narrower** context or null. This makes the selection
mandatory for new grants and personal tokens. Validate against current access
both at consent and on each call. Never use a restriction to widen scopes.
Existing credentials without a selection keep their original access.
The client exposes `consent.requestedScopes` even without resource choices.
Show the granted `connection.scopes` and the selection on the account page.
These describe the original grant. Current membership can narrow access further.
The client exposes choices on connections and consent. Pass the selection to
`issuer.issue({ ...form, restriction })` or `client.decide(true, restriction)`.
Refreshes and delegated tokens preserve the selection. Use identifiers only,
as the selection also appears in the authenticated connection listing.

The same policy is enforced by `createAuth`, the Workers OAuth provider and the
workspace handler. Use `defineRestrictions(parseSelection, parseChoices)` from
the client or root entry point to share validation between UI and server. The
contract encodes a validated selection as JSON, decodes stored values, and
adapts typed rules via `contract.policy({ choices, apply, contains, scopes })`.
Treat the selection as untrusted input. Keep parsers synchronous and reject
unknown fields. Return null to deny access. An unconfigured resource rejects
credentials carrying restrictions.

Additional workspace OAuth and personal token scopes must appear both in the policy's `scopes`
and the current principal's permissions. The base `workspace.read` is still
required. The application enforces the intersection of the selection and
current scopes in `apply`. For a legacy grant without a selection, explicitly select resources when issuing a child token under a restriction policy. Otherwise omit `restriction` to inherit
the original selection. A different selection must pass validation and
`contains(parent, child)` must prove it is a subset. Child scopes and lifetime
remain bounded by the grant. Keep the credential version namespace separate
from the reserved `restricted-v1:` prefix.

For personal tokens, pass the full set, for example
`issuer.issue({ label: 'Report', lifetime: 7, write: false, scopes: ['workspace.read', 'reports.read'], restriction })`.
Omit `scopes` for the existing read or read/write preset. The set must agree
with `write`. Personal tokens cannot request `tokens.issue`.

To offer OAuth step-up, supply `stepUp(context, tool, granted)` on the workspace.
Return the required scopes only for operations the caller may discover and
obtain with renewed consent. Return undefined for private tools, role denials
and resource restrictions. For example, an inventory app may explicitly allow
its reserve operation to be disclosed for the selected warehouse.

```ts
function stepUp(context, name) {
  if (name !== 'reserve' || !context.canRequestReservations) return;
  const entry = catalog.inspect(context, true).find(item => item.rule.name === name);
  if (entry?.visible) return entry.rule.scopes;
}
```

Here the action declares both `workspace.write` and its application scopes.
The handler adds `workspace.read` and checks current membership. Send every
scope required by the operation in one challenge. Never expose raw inspection
results. A missing scope produces HTTP 403 with a Bearer
challenge after checking current permissions. Personal tokens never trigger
an OAuth challenge. Existing credentials retain their original selection.

## Upgrading tools

Keep identity and tenant scope stable on resume. Refresh all grants before dispatch.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/tool-migration.md).
