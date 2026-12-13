# @agent-inside/auth

Use the same business permissions for an in-app agent, a personal token and an
external OAuth client. The host authenticates the user, verifies the selected
tenant and venue, and supplies a fresh set of services and permissions.

## One policy for Agent and MCP

```ts
import { createAgent, tool, ToolKind, type ToolContext } from '@agent-inside/core';
import { createAuth, type Principal } from '@agent-inside/auth';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { membership, inventoryFor, provider, storage, oauth, activeScopes } from './app';

type Services = { inventory: ReturnType<typeof inventoryFor> };
const tools = {
  stock: tool({
    kind: ToolKind.Read,
    permissions: ['inventory.read'],
    description: 'Get the current stock for a SKU',
    inputSchema: z.object({ sku: z.string() }),
    execute: ({ sku }, { context }: ToolContext<Services>) => context.inventory.count(sku),
  }),
};

async function authorize(principal: Principal) {
  const member = await membership(principal);
  if (!member) return null;
  return {
    context: { inventory: inventoryFor(member) },
    permissions: member.permissions,
    accessVersion: member.accessVersion,
  };
}

const auth = createAuth({ resource: 'https://shop.example/mcp', storage, oauth, activeScopes, authorize });
const agent = createAgent({ provider, tools, auth });
const mcp = createMcpServer({ name: 'inventory', version: '1', tools, auth });
```

For in-app use alone, `createAuth({ authorize })` is sufficient. Every protected
tool declares at least one permission. All listed permissions are required.
Multiple tools may require the same permission. The names of the tools are
independent of the scopes. Keep business checks in the service, including row
ownership, current permissions at write time and Action approval.

### In-app conversations

```ts
const principal = { userId: user.id, tenantId: tenant.id, venueId: venue.id };
const turn = await agent.run(message, { principal, threadId, budget: { limitTokens, accountId: tenant.id } });
const thread = agent.resumeThread(turn.threadId, { principal });
await thread.run('How many would remain after selling two?');
```

Use a trusted server session to select the principal. Use `venueId: null` only
for intentional tenant-wide access. Reject an unknown tenant, venue or membership.
Never substitute a currently selected venue for the one in a grant.

A thread binds the principal. Each turn resolves membership after obtaining the
thread lock. History, including compacted summaries, is partitioned by principal,
permissions, tool list and `accessVersion`. Use a persistent, nonempty version
string that changes whenever data visibility changes, including revocation and
re-grant between turns. A role name alone cannot distinguish these events.
A changed partition returns `thread_not_found`. Start a fresh conversation.
Old records remain subject to the host's retention policy.

A per-run budget defaults to the tenant and user across venues and membership
versions. Set a stable `budget.accountId` for another billing unit. Use shared
transactional storage for shared balances. A startup budget remains shared.

## Personal tokens and existing OAuth servers

```ts
app.all('/mcp', c => mcp.handle(c.req.raw));
app.get('/.well-known/oauth-protected-resource/mcp', () => auth.metadata());
app.post('/mcp/tokens', c => auth.issueToken(c.req.raw));
```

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
  Return `{ principal, scopes, clientId, grantId, expiresAt }` from verified
  claims or null. Use canonical IDs across login methods. Mount the public
  metadata route at `auth.metadataUrl`. The issuer manages consent and refresh.

```ts
const { id, secret } = await auth.tokens.issue({
  principal, scopes: ['inventory.read'], label: 'Warehouse', expiresAt: Date.now() + 3600000,
});
const connected = await auth.tokens.list(principal);
await auth.tokens.revoke(principal, id);
```

Show the secret once and send it as a Bearer credential. The prefix `ai_pat_`
is reserved when PAT storage is enabled.

### Issue a PAT from an OAuth access token

Enable this optional application endpoint only for clients that need it.
Send a Bearer access token to `POST /mcp/tokens` with this JSON shape.
Use Unix milliseconds for all expiry values.

```ts
const body = { label: 'Stock reader', scopes: ['inventory.read'], expiresAt: Date.now() + 60000 };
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
  scopesSupported: ['inventory.read', 'tokens.issue'],
  defaultHandler: loginAndConsent,
  storage: env => tokenStore(env),
  authorize,
});
```

In the host's authorization handler, use the provider's consent helpers, verify
the session and selected membership, protect the form against CSRF and display
the requested scopes. After explicit consent, complete the authorized request
with a fresh grant link. Only grant scopes requested by the client and approved
by the user and application.

```ts
const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
  request: approvedRequest,
  ...workersGrant(principal),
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
