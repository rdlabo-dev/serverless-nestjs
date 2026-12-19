import type { PortableTools } from '@agent-inside/core';
import { scopeGrant } from '@agent-inside/core/access';
import { authorizationErrorRedirect, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { createWorkersOAuthProvider, workersGrant } from './workers-oauth.js';
import { actionInbox, tokenStore, type PendingAction, type WorkspaceStore } from './approvals.js';
import { ownsToken, personalTokens } from './tokens.js';
import {
  validSelection,
  type Restrictions,
  storedVersion,
  resolveAccess,
  type Access,
  type Principal,
} from './policy.js';

import {
  WorkspaceScope,
  workspacePolicy,
  tokenOptions,
  type TokenDurations,
  validToken,
  workspaceRoutes,
} from './workspace-policy.js';

type Environment = { OAUTH_KV: KVNamespace; OAUTH_PROVIDER?: OAuthHelpers; principal?: Principal };
/** Connects OAuth consent and management routes to the workspace store, membership checks and MCP handler. */
export interface WorkspaceOptions<C extends object> {
  resource: string;
  consentPage: string;
  managementPath: string;
  allowNonExpiringTokens?: boolean;
  tokenDurations?: TokenDurations;
  /** Only the authenticated management flow may select a restriction. */
  restrictions?: Restrictions<C> & {
    choices(context: C, requested: readonly string[]): unknown;
    scopes?: readonly string[];
  };
  /** Return the complete required scopes only for operations safe to disclose to this OAuth client. */
  stepUp?(context: C, tool: PortableTools[string], granted: readonly string[]): readonly string[] | undefined;
  store: WorkspaceStore;
  /** Resolve workspace access for the signed-in principal. */
  authorize(principal: Principal): Promise<{ context: C; scopes: readonly string[]; credentialVersion: string } | null>;
  mcp: {
    readonly authorization: 'manual';
    /** Dispatch the authenticated MCP request with the resolved access. */
    handle: (
      request: Request,
      access: {
        context: C;
        consumeApproval:
          | null
          | ((
              name: string,
              input: unknown,
              preview: import('@agent-inside/core').ToolPreview,
            ) => Promise<string | undefined>);
      },
      challenge?: (tool: PortableTools[string]) => Promise<Response | undefined>,
    ) => Promise<Response>;
  };
}
function forbidden() {
  return new Response('Forbidden', { status: 403 });
}
function invalid() {
  return new Response('Invalid workspace request', { status: 400 });
}
function json(body: unknown) {
  return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
}

/** The host supplies a principal only on its own authenticated management route. */
export function createWorkersWorkspace<C extends object>(options: WorkspaceOptions<C>) {
  const { store, managementPath, restrictions } = options;
  const scopes: string[] = Object.values(WorkspaceScope);
  for (const name of restrictions?.scopes ?? []) {
    if (!/^[A-Za-z0-9._:-]+$/.test(name) || scopes.includes(name)) throw new TypeError('Invalid workspace scope');
    scopes.push(name);
  }
  if (options.mcp.authorization !== 'manual') throw new TypeError('Expected a manual MCP server');
  async function authorize(principal: Principal): Promise<Access<C> | null> {
    const access = await options.authorize(principal);
    return access && { ...access, accessVersion: access.credentialVersion };
  }
  const target = new URL(options.resource);
  const resource = target.href;
  const consent = new URL(options.consentPage);
  if (target.protocol !== 'https:' || consent.protocol !== 'https:') throw new TypeError('HTTPS required');
  const audienceOf = ({ tenantId, scopeId }: Principal) => JSON.stringify([resource, tenantId, scopeId]);
  const actionAudience = (principal: Principal, version: string) => JSON.stringify([audienceOf(principal), version]);
  const storage = tokenStore(store);
  const tokens = personalTokens({ storage }, resource, { authorize, restrictions });
  const routes = workspaceRoutes(resource);
  const authorizeEndpoint = routes.authorize;

  async function manage(request: Request, api: OAuthHelpers, principal: Principal) {
    const access = await resolveAccess({ authorize }, principal);
    if (!access) return forbidden();
    const choices = (requested: readonly string[]) =>
      restrictions ? { choices: restrictions.choices(access.context, requested) } : {};
    const mayGrant = (requested: unknown): requested is string[] =>
      Array.isArray(requested) &&
      requested.includes(WorkspaceScope.Read) &&
      new Set(requested).size === requested.length &&
      scopeGrant({ current: access.scopes, scopes, requested }).allowsRequested;
    const owner = principal.userId;
    const audience = audienceOf(principal);
    const pendingAudience = actionAudience(principal, access.credentialVersion);
    const isPending = (r: PendingAction) =>
      r.owner === owner && r.audience === pendingAudience && !r.approved && r.expiresAt > Date.now();
    async function listGrants() {
      const grants = [];
      let cursor: string | undefined;
      do {
        const page = await api.listUserGrants(owner, { limit: 100, cursor });
        grants.push(...page.items.filter(g => g.userId === owner && g.metadata?.audience === audience));
        cursor = page.cursor;
      } while (cursor);
      return grants;
    }
    const issuancePolicy = () => tokenOptions(access.scopes, options.allowNonExpiringTokens, options.tokenDurations);
    if (request.method === 'GET') {
      const [records, grants] = await Promise.all([store.list(owner, true), listGrants()]);
      return json({
        endpoint: resource,
        approvalMinutes: workspacePolicy.approvalMinutes,
        tokenOptions: issuancePolicy(),
        ...choices(access.scopes),
        tokens: records.flatMap(r =>
          'principal' in r &&
          ownsToken(r, principal, resource) &&
          r.credentialVersion === storedVersion(access.credentialVersion, r.restriction)
            ? [
                {
                  id: r.id,
                  label: r.label,
                  expiresAt: r.expiresAt,
                  lastUsedAt: r.lastUsedAt,
                  scopes: r.scopes,
                  restriction: r.restriction,
                },
              ]
            : [],
        ),
        grants: grants.map(({ id, clientId, scope, metadata }) => ({
          id,
          clientId,
          scope,
          restriction: metadata?.restriction,
        })),
        pending: records.flatMap(r =>
          'approved' in r && isPending(r)
            ? [
                {
                  id: r.id,
                  client: r.client,
                  description: r.description,
                  name: r.name,
                  input: r.input,
                  expiresAt: r.expiresAt,
                },
              ]
            : [],
        ),
      });
    }
    if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json')
      return invalid();
    const body = await request.json<Record<string, unknown>>().catch(() => null);
    if (!body) return invalid();
    const { action, id, restriction } = body;
    const validRestriction = (requested: readonly string[]) =>
      validSelection(restrictions, access.context, restriction, requested);
    if (action === 'issue') {
      const policy = issuancePolicy();
      if (!policy) return forbidden();
      const form = {
        label: body.label,
        write: body.write,
        lifetime: body.lifetime === undefined ? policy.defaults.lifetime : body.lifetime,
      };
      if (!validToken(form, policy)) return invalid();
      if (form.write && !policy.canWrite) return forbidden();
      const requested =
        body.scopes === undefined
          ? form.write
            ? [WorkspaceScope.Read, WorkspaceScope.Write]
            : [WorkspaceScope.Read]
          : body.scopes;
      if (
        !mayGrant(requested) ||
        requested.includes(WorkspaceScope.Issue) ||
        requested.includes(WorkspaceScope.Write) !== form.write
      )
        return invalid();
      if (!validRestriction(requested)) return invalid();
      // Reserve before minting. A lost response must never cause a second mint.
      const { requestId } = body;
      if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestId))
        return invalid();
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify([owner, audience, requestId])),
      );
      const key = 'issue:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      if (
        !(await store.insert(key, owner, {
          kind: 'issuance',
          id: crypto.randomUUID(),
          expiresAt: Date.now() + 86400000,
        }))
      )
        return new Response(null, { status: 409 });
      const days = form.lifetime;
      return json(
        await tokens.issue({
          principal,
          scopes: requested,
          ...(typeof restriction === 'string' && { restriction }),
          label: form.label.trim(),
          expiresAt: days === 'never' ? null : Date.now() + days * 86400000,
        }),
      );
    }
    if (typeof id === 'string') {
      if (action === 'revokeToken') await tokens.revoke(principal, id);
      else if (action === 'revokeGrant' && (await listGrants()).some(g => g.id === id))
        await api.revokeGrant(id, owner);
      else if (action === 'approve' || action === 'decline') {
        const records = await store.list(owner);
        if (!records.some(r => 'approved' in r && r.id === id && isPending(r))) return forbidden();
        if (!(await (action === 'approve' ? store.approve(owner, id) : store.decline(owner, id)))) return forbidden();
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
    if (!mayGrant(parsed.scope)) return forbidden();
    if (action === 'describe') return json({ ...(await api.describeConsent(parsed)), ...choices(parsed.scope) });
    if (action === 'deny') return json({ redirectTo: authorizationErrorRedirect(parsed, 'access_denied') });
    if (action !== 'allow' || !validRestriction(parsed.scope)) return invalid();
    const grant = workersGrant(
      principal,
      access.credentialVersion,
      typeof restriction === 'string' ? restriction : undefined,
    );
    const { redirectTo } = await api.completeAuthorization({
      ...grant,
      metadata: { ...grant.metadata, audience },
      request: parsed,
      scope: parsed.scope,
    });
    return json({ redirectTo });
  }

  function provider(ctx: ExecutionContext) {
    return createWorkersOAuthProvider<Environment, C>({
      resourceMetadata: { resource },
      scopesSupported: scopes,
      requiredScopes: [WorkspaceScope.Read],
      authorizeEndpoint,
      tokenEndpoint: routes.token,
      clientRegistrationEndpoint: routes.register,
      restrictions,
      storage: () => storage,
      authorize,
      mcp: {
        authorization: 'manual',
        async handle(request, { context, scopes: effective, identity }) {
          if (!effective.includes(WorkspaceScope.Read)) return forbidden();
          // A refresh rotates the bearer, not the grant. PAT ids are digests, never raw bearer values.
          const credential = 'id' in identity ? identity.id : identity.grantId;
          const client = 'label' in identity && typeof identity.label === 'string' ? identity.label : identity.clientId;
          const audience = actionAudience(identity.principal, identity.credentialVersion);
          const approve =
            effective.includes(WorkspaceScope.Write) && typeof credential === 'string' && credential
              ? actionInbox(
                  store,
                  identity.principal.userId,
                  audience,
                  client ?? 'Personal token',
                  JSON.stringify([audience, 'id' in identity ? 'pat' : 'oauth', credential]),
                )
              : undefined;
          // Use dispatch time even if the token expires while the operation runs.
          const started = Date.now();
          const { stepUp } = options;
          const challenge =
            stepUp && !('id' in identity)
              ? async (tool: PortableTools[string]) => {
                  const needed = stepUp(context, tool, identity.scopes);
                  if (
                    !needed?.length ||
                    needed.includes(WorkspaceScope.Issue) ||
                    !needed.some(name => !identity.scopes.includes(name))
                  )
                    return;
                  const current = await authorize(identity.principal);
                  if (
                    !current ||
                    current.credentialVersion !== identity.credentialVersion ||
                    !scopeGrant({ current: current.scopes ?? [], scopes, requested: needed }).allowsRequested
                  )
                    return;
                  const requested = [...new Set([WorkspaceScope.Read, ...needed])].join(' ');
                  const metadata = new URL(routes.resourceMetadata, resource).href;
                  return new Response('Forbidden', {
                    status: 403,
                    headers: {
                      'WWW-Authenticate':
                        'Bearer error="insufficient_scope", scope="' +
                        requested +
                        '", resource_metadata="' +
                        metadata +
                        '"',
                      'Cache-Control': 'no-store',
                    },
                  });
                }
              : undefined;
          const response = await options.mcp.handle(
            request,
            {
              context,
              consumeApproval: approve
                ? (name, input, preview) => approve(name, input, preview.summary, preview)
                : null,
            },
            challenge,
          );
          const personal = 'id' in identity && !('parent' in identity && identity.parent);
          if (response.ok && personal && typeof identity.id === 'string' && store.recordTokenUse) {
            // A bookkeeping failure must never turn a completed mutation into a retry.
            const warn = () => console.warn('Token usage update failed');
            try {
              ctx.waitUntil(store.recordTokenUse(identity.id, started).catch(warn));
            } catch {
              warn();
            }
          }
          return response;
        },
      },
      defaultHandler: {
        async fetch(request, env) {
          const url = new URL(request.url);
          if (url.pathname === managementPath && env.principal && env.OAUTH_PROVIDER)
            return manage(request, env.OAUTH_PROVIDER, env.principal);
          if (url.pathname !== authorizeEndpoint || request.method !== 'GET')
            return new Response(null, { status: 404 });
          const page = new URL(consent);
          page.hash = encodeURIComponent(url.search);
          return Response.redirect(page.href, 302);
        },
      },
    });
  }
  return {
    /** Dispatch a request for the configured origin using the Worker’s KV namespace and execution context. */
    fetch(request: Request, kv: KVNamespace, ctx: ExecutionContext, principal?: Principal) {
      if (new URL(request.url).origin !== target.origin) return forbidden();
      return provider(ctx).fetch(request, { OAUTH_KV: kv, principal }, ctx);
    },
  };
}
