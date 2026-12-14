import { authorizationErrorRedirect, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { createWorkersOAuthProvider, workersGrant } from './cloudflare.js';
import { actionInbox, tokenStore, type WorkspaceStore } from './approvals.js';
import { personalTokens } from './tokens.js';
import { session, type Access, type Principal } from './policy.js';

export const WorkspaceScope = { Read: 'workspace.read', Write: 'workspace.write', Issue: 'tokens.issue' } as const;
const scopes = Object.values(WorkspaceScope);
type Environment = { OAUTH_KV: KVNamespace; OAUTH_PROVIDER?: OAuthHelpers; principal?: Principal };
export interface WorkspaceOptions<C extends object> {
  resource: string;
  consentPage: string;
  managementPath: string;
  store: WorkspaceStore;
  authorize(principal: Principal): Promise<Access<C> | null>;
  handle(
    request: Request,
    context: C,
    approve?: (name: string, input: unknown) => Promise<string | undefined>,
  ): Promise<Response>;
}
const forbidden = () => new Response('Forbidden', { status: 403 });
const invalid = () => new Response('Invalid workspace request', { status: 400 });
const json = (body: unknown) => Response.json(body, { headers: { 'Cache-Control': 'no-store' } });

/** The host supplies a principal only on its own authenticated management route. */
export function createWorkersWorkspace<C extends object>(options: WorkspaceOptions<C>) {
  const { resource, store, authorize, managementPath } = options;
  const target = new URL(resource);
  const consent = new URL(options.consentPage);
  if (target.protocol !== 'https:' || consent.protocol !== 'https:') throw new TypeError('HTTPS required');
  const audienceOf = ({tenantId, scopeId}:Principal) => JSON.stringify([resource,tenantId,scopeId]);
  const storage = tokenStore(store);
  const tokens = personalTokens({ storage }, resource, { authorize });
  const authorizeEndpoint = '/oauth/authorize';

  async function manage(request: Request, api: OAuthHelpers, principal: Principal) {
    const access = await session({ authorize }, principal).authorize();
    if (!access) return forbidden();
    const owner = principal.userId;
    const audience = audienceOf(principal);
    const grants = [];
    let cursor: string | undefined;
    do {
      const page = await api.listUserGrants(owner, { limit: 100, cursor });
      grants.push(...page.items.filter((g) => g.userId === owner && g.metadata?.audience === audience));
      cursor = page.cursor;
    } while (cursor);
    if (request.method === 'GET') {
      const records = await store.list(owner);
      return json({
        tokens: (await tokens.list(principal)).map(({ id, label, expiresAt, scopes }) => ({
          id,
          label,
          expiresAt,
          scopes,
        })),
        grants: grants.map(({ id, clientId, scope }) => ({ id, clientId, scope })),
        pending: records.filter((r) => 'approved' in r && r.owner === owner && r.audience === audience && !r.approved && r.expiresAt > Date.now()),
      });
    }
    if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json')
      return invalid();
    const body = await request.json<Record<string, unknown>>().catch(() => null);
    if (!body) return invalid();
    const { action, id } = body;
    if (action === 'issue') {
      if (
        typeof body.label !== 'string' ||
        !body.label.trim() ||
        body.label.length > 80 ||
        typeof body.write !== 'boolean'
      )
        return invalid();
      const requested = body.write ? [WorkspaceScope.Read, WorkspaceScope.Write] : [WorkspaceScope.Read];
      if (![...requested, WorkspaceScope.Issue].every((s) => access.permissions.includes(s))) return forbidden();
      return json(
        await tokens.issue({
          principal,
          scopes: requested,
          label: body.label.trim(),
          expiresAt: Date.now() + 90 * 86400000,
        }),
      );
    }
    if (typeof id === 'string') {
      if (action === 'revokeToken') await tokens.revoke(principal, id);
      else if (action === 'revokeGrant' && grants.some((g) => g.id === id)) await api.revokeGrant(id, owner);
      else if (action === 'approve' || action === 'decline') {
        const records = await store.list(owner);
        if (
          !records.some(
            (r) => 'approved' in r && r.owner === owner && r.audience === audience && r.id === id && !r.approved && r.expiresAt > Date.now(),
          )
        )
          return forbidden();
        if (!(await (action === 'approve' ? store.approve(owner, id) : store.remove(owner, id)))) return forbidden();
      } else return invalid();
      return json({ ok: true });
    }
    if (typeof body.query !== 'string' || !body.query.startsWith('?')) return invalid();
    const parsed = await api
      .parseAuthRequest(new Request(target.origin + authorizeEndpoint + body.query))
      .catch(() => null);
    if (
      !parsed ||
      parsed.resource !== resource ||
      parsed.responseType !== 'code' ||
      parsed.codeChallengeMethod !== 'S256' ||
      !parsed.codeChallenge
    )
      return invalid();
    if (!parsed.scope.length) parsed.scope = [WorkspaceScope.Read];
    if (
      !parsed.scope.includes(WorkspaceScope.Read) ||
      !parsed.scope.every((s) => scopes.some((scope) => scope === s) && access.permissions.includes(s))
    )
      return forbidden();
    if (action === 'describe') return json(await api.describeConsent(parsed));
    if (action === 'deny') return json({ redirectTo: authorizationErrorRedirect(parsed, 'access_denied') });
    if (action !== 'allow') return invalid();
    const grant = workersGrant(principal, access.credentialVersion);
    const { redirectTo } = await api.completeAuthorization({
      ...grant,
      metadata: { ...grant.metadata, audience },
      request: parsed,
      scope: parsed.scope,
    });
    return json({ redirectTo });
  }

  const provider = createWorkersOAuthProvider<Environment, C>({
    resourceMetadata: { resource },
    scopesSupported: scopes,
    requiredScopes: [WorkspaceScope.Read],
    authorizeEndpoint,
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    storage: () => storage,
    authorize,
    mcp: {
      authorization: 'manual',
      async handle(request, { context, permissions, identity }) {
        if (!permissions.includes(WorkspaceScope.Read)) return forbidden();
        const binding = JSON.stringify([
          resource,
          identity.principal,
          identity.credentialVersion,
          request.headers.get('authorization'),
        ]);
        const approve = permissions.includes(WorkspaceScope.Write)
          ? actionInbox(store, identity.principal.userId, audienceOf(identity.principal), identity.clientId ?? 'Personal token', binding)
          : undefined;
        return options.handle(request, context, approve);
      },
    },
    defaultHandler: {
      async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === managementPath && env.principal && env.OAUTH_PROVIDER)
          return manage(request, env.OAUTH_PROVIDER, env.principal);
        if (url.pathname !== authorizeEndpoint || request.method !== 'GET') return new Response(null, { status: 404 });
        const page = new URL(consent);
        page.hash = encodeURIComponent(url.search);
        return Response.redirect(page.href, 302);
      },
    },
  });
  return {
    fetch(request: Request, kv: KVNamespace, ctx: ExecutionContext, principal?: Principal) {
      if (new URL(request.url).origin !== target.origin) return forbidden();
      return provider.fetch(request, { OAUTH_KV: kv, principal }, ctx);
    },
  };
}
