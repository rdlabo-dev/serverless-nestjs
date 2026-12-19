import { tokenIssueScope } from '@agent-inside/core/access';
import { resourceRoutes } from './resource-routes.js';
import OAuthProvider, {
  ExternalTokenError,
  getOAuthApi,
  type OAuthProviderOptions,
  type OAuthResourceAuth,
} from '@cloudflare/workers-oauth-provider';
import {
  grant,
  snapshot,
  readVersion,
  storedVersion,
  validId,
  type Access,
  type Policy,
  type Principal,
  type Identity,
} from './policy.js';
import { personalTokens, type TokenStore } from './tokens.js';

/** Configures Workers OAuth with a host handler that maps effective scopes and identity into MCP tool context. */
export type WorkersAuthOptions<Env, C extends object, P extends string = string> = Omit<
  OAuthProviderOptions<Env>,
  'resourceMetadata' | 'apiRoute' | 'apiHandler' | 'apiHandlers' | 'resolveExternalToken'
> & {
  resourceMetadata: OAuthProviderOptions<Env>['resourceMetadata'] & { scopes_supported?: never };
  mcp: {
    readonly authorization: 'manual';
    /** Dispatch the authenticated MCP request with the resolved access. */
    handle: (
      request: Request,
      access: { context: C; scopes: readonly string[]; identity: Identity },
    ) => Promise<Response>;
  };
  restrictions?: Policy<C, P>['restrictions'];

  /** Resolve the principal's access using the current Workers environment. */
  authorize(principal: Principal, env: Env): Promise<Access<NoInfer<C>, NoInfer<P>> | null>;
  /** Select the token store for this environment. */
  storage?(env: Env): TokenStore;
};

/** Builds matching grant metadata and protected properties for a single Workers OAuth consent. */
export function workersGrant(principal: Principal, credentialVersion: string, restriction?: string) {
  if (!validId(credentialVersion)) throw new TypeError('Expected credentialVersion');
  if (restriction !== undefined && !validId(restriction)) throw new TypeError('Invalid restriction');
  const selection = restriction === undefined ? {} : { restriction };
  const { userId, tenantId, scopeId } = snapshot(principal);
  const grantId = crypto.randomUUID();
  return {
    userId,
    metadata: { grantId, ...selection },
    props: {
      credentialVersion: storedVersion(credentialVersion, restriction),
      grantId,
      tenantId,
      scopeId,
      ...selection,
    },
  };
}

/** Creates a Workers OAuth provider that checks current access before forwarding requests to the host MCP handler. */
export function createWorkersOAuthProvider<Env, C extends object, P extends string = string>(
  options: WorkersAuthOptions<Env, C, P>,
) {
  const { mcp, authorize, restrictions, storage: configure, ...provider } = options;
  if (mcp.authorization !== 'manual') throw new TypeError('Workers OAuth requires an MCP server without auth');
  const resource = new URL(provider.resourceMetadata.resource);
  const routes = resourceRoutes(resource);
  if (provider.resourceMetadata.scopes_supported !== undefined)
    throw new TypeError('Use scopesSupported for available scopes and requiredScopes for mandatory scopes');
  const challenge = 'Bearer resource_metadata="' + new URL(routes.resourceMetadata, resource).href + '"';
  const required = provider.requiredScopes ?? [];
  if (configure && required.includes(tokenIssueScope))
    throw new TypeError('Personal tokens cannot require ' + tokenIssueScope);
  function policy(env: Env) {
    return {
      restrictions,
      authorize: (p: Principal) => authorize(p, env),
    };
  }
  function tokens(env: Env) {
    return (
      configure &&
      personalTokens(
        {
          storage: configure(env),
          async activeScopes({ grantId, principal, clientId }) {
            const api = getOAuthApi(config, env);
            let cursor: string | undefined;
            do {
              const page = await api.listUserGrants(principal.userId, { cursor, limit: 100 });
              const parent = page.items.find(
                item =>
                  item.userId === principal.userId && item.clientId === clientId && item.metadata?.grantId === grantId,
              );
              if (parent) return parent.expiresAt && parent.expiresAt * 1000 <= Date.now() ? null : parent.scope;
              cursor = page.cursor;
            } while (cursor);
            return null;
          },
        },
        resource.href,
        policy(env),
      )
    );
  }
  const config: OAuthProviderOptions<Env> = {
    ...provider,
    resourceMetadata: { ...provider.resourceMetadata, resource: resource.href },
    apiRoute: routes.resource,
    resolveExternalToken: configure
      ? async ({ token, env }) => {
          if (!token.startsWith('ai_pat_')) return null;
          try {
            const verified = await tokens(env)?.verify(token);
            return verified ? { audience: resource.href, props: verified } : null;
          } catch {
            throw new ExternalTokenError('temporarily_unavailable', {
              statusCode: 503,
              description: 'Authorization unavailable',
            });
          }
        }
      : undefined,
    apiHandler: {
      async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const issue = !!configure && url.pathname === routes.issue;
        if (url.origin !== resource.origin || (!issue && url.pathname !== routes.resource))
          return new Response(null, { status: 404 });
        const { auth, props } = ctx as typeof ctx & { auth: OAuthResourceAuth };
        try {
          // The SDK sets userId only for native grants. External credentials
          // carry the verified token record from resolveExternalToken.
          let identity: Identity;
          if (auth.userId) {
            const { tenantId, scopeId, grantId, credentialVersion, restriction } = props as Pick<
              Principal,
              'tenantId' | 'scopeId'
            > & {
              grantId?: string;
              restriction?: string;
              credentialVersion: string;
            };
            identity = {
              principal: { userId: auth.userId, tenantId, scopeId },
              credentialVersion: readVersion(credentialVersion, restriction),
              scopes: auth.scope,
              restriction,
              clientId: auth.clientId,
              grantId,
              expiresAt: auth.expiresAt === undefined ? undefined : auth.expiresAt * 1000,
            };
          } else {
            if (!configure || !auth.token.startsWith('ai_pat_')) return new Response('Forbidden', { status: 403 });
            identity = props as Identity;
          }
          if (issue) {
            const issuer = tokens(env);
            if (!auth.userId || !issuer) return new Response('Forbidden', { status: 403 });
            return await issuer.delegate(request, identity, required);
          }
          const access = await grant(policy(env), identity, challenge, required);
          if (access instanceof Response) return access;
          return mcp.handle(request, { ...access, identity });
        } catch {
          return new Response('Authorization unavailable', { status: 503 });
        }
      },
    },
  };
  return new OAuthProvider<Env>(config);
}
