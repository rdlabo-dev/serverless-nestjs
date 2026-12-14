# @agent-inside/auth

Use the same business permissions for an in-app agent, a personal token and an
external OAuth client. The host authenticates the user, verifies the selected
tenant and scope, and supplies a fresh set of services and permissions.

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

```ts
import { definePermissions, ToolKind, type ToolContext } from '@agent-inside/core/tools';
import { createAuth, type Principal } from '@agent-inside/auth';
import { z } from 'zod';
import { membership, inventoryFor, provider, storage, oauth, activeScopes } from './app';

const Permission = { InventoryRead: 'inventory.read', IssueTokens: 'tokens.issue' } as const;
const permissions = definePermissions(Permission);

type Services = { inventory: ReturnType<typeof inventoryFor> };
const tools = {
  stock: permissions.tool({
    kind: ToolKind.Read,
    permissions: [Permission.InventoryRead],
    description: 'Get the current stock for a SKU',
    inputSchema: z.object({ sku: z.string() }),
    async execute({ sku }, { context }: ToolContext<Services>) {
      return { sku, count: await context.inventory.count(sku) };
    },
  }),
};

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

Use your existing string enum or an `as const` map. `permissions.tool` requires
at least one known permission and checks each name when registering a tool.
Let TypeScript infer the service and permission types. Supplying only the
service type as in `createAuth<Services>` leaves grant names typed as `string`.
Pass the catalog to `createAuth` or `createWorkersOAuthProvider` to check
the grants returned by `authorize` against the same names. Use
`permissions.isPermission` to narrow database strings. Unknown grants are
discarded at runtime. The catalog never grants access by itself. OAuth scopes remain
strings on the wire. Use plain `tool()` only for operations without declared permissions.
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
The [offline example](../../examples/shared.mjs) includes a local implementation.

```ts
import { createAgent } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';

const resource = 'https://shop.example/mcp';
const auth = createAuth({ permissions, authorize, resource, storage });
const agent = createAgent({ provider, tools, auth });
const mcp = createMcpServer({ name: 'inventory', version: '1.0.0', tools, auth });
```

### In-app conversations

```ts
import { createAgent } from '@agent-inside/core';
const agent = createAgent({ provider, tools, auth: createAuth({ permissions, authorize }) });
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
A changed partition returns `thread_not_found`. Start a fresh conversation.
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

The workspace client accepts `issue(label, write, lifetime)`. Choose 7, 30 or 90 days (default 90). The additional `'never'` option requires `allowNonExpiringTokens: true` on the workspace server. Stores must keep null expiry records until removed.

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

Install `@cloudflare/workers-oauth-provider` (1.4.2 or compatible), bind
`OAUTH_KV` and use Workers types. Only this subpath imports the
[official provider](https://github.com/cloudflare/workers-oauth-provider).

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

The provider owns discovery, code exchange, refresh and revocation. The adapter
uses its verified identity and protected grant properties. With `storage` it
also serves `POST /mcp/tokens` and checks the linked grant through the provider
on each PAT use. Include every configured `requiredScopes` entry in the requested
PAT scopes. The adapter rejects an incomplete grant before storing a token. Omit `storage` for OAuth alone. Account for the consistency of
the backing stores and recheck sensitive writes at the business API.

The [workerd integration test](test/cloudflare.test.mjs) uses a local client,
PKCE, refresh and revocation. Its fixture simulates consent and must never be deployed.

## A workspace on Cloudflare Workers

Use `createWorkersWorkspace` from `@agent-inside/auth/cloudflare` to connect
the Workers OAuth provider, personal tokens and action approvals. Mount the
paths returned by `workspaceRoutes(resource)` from `@agent-inside/auth/client`.
Protect the separate management path with your own login and pass a server-derived
principal there. Use `workspaceClient` with that authenticated session in the UI.
Read the token lifetime, label length and approval window from `workspacePolicy`.

Pass a server created with `createMcpServer({ name, version, catalog })` as
`mcp`. Return `{ context, permissions, credentialVersion }` from `authorize`.
Change the credential version when a membership ends. Current roles belong
in the request context. The server hides actions on read-only connections.

On the client, create one `workspaceClient({ url, headers, isCurrent, onChange })`
per signed-in view. Supply the application's authenticated headers and a check
for the active session. Call `open(location.hash)` to show consent or connections,
`issue(label, write)` to create a personal token, `hide()` to clear its secret
and `close()` on sign-out or navigation. The client refreshes connections after
each change. Keep the secret out of persistent application state.

The first request for a change creates a pending
item. After approval, repeat the operation on the same connection within the
original window. JSON object key order can change. The values and array order
must match. Refreshing an OAuth token keeps its grant. A different grant or
personal token cannot consume the receipt.

Store live records on the primary database. Enforce unique keys and atomic
conditional approval and deletion. Use the returned receipt ID as an idempotency
key in the business transaction. Approval alone never performs the write.
