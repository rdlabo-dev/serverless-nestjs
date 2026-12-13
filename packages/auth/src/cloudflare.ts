import OAuthProvider, {
  ExternalTokenError,
  getOAuthApi,
  type OAuthProviderOptions,
  type OAuthResourceAuth,
} from '@cloudflare/workers-oauth-provider';
import { grant, snapshot, type Access, type Principal, type Identity } from './policy.js';
import { personalTokens, type TokenStore } from './tokens.js';

export type WorkersAuthOptions<Env, C extends object> = Omit<
  OAuthProviderOptions<Env>,
  'apiRoute' | 'apiHandler' | 'apiHandlers' | 'resolveExternalToken'
> & {
  mcp: { handle(request: Request, access: { context: C; permissions: readonly string[] }): Promise<Response> };
  authorize(principal: Principal, env: Env): Promise<Access<NoInfer<C>> | null>;
  storage?(env: Env): TokenStore;
};

// Store a random consent link in both the protected props and the grant listing.
export function workersGrant(principal: Principal) {
  const { userId, tenantId, venueId } = snapshot(principal);
  const grantId = crypto.randomUUID();
  return {
    userId,
    metadata: { grantId },
    props: { grantId, tenantId, venueId },
  };
}

export function createWorkersOAuthProvider<Env, C extends object>(options: WorkersAuthOptions<Env, C>) {
  const { mcp, authorize, storage: configure, ...provider } = options;
  const resource = new URL(provider.resourceMetadata.resource);
  const required = provider.requiredScopes ?? provider.resourceMetadata.scopes_supported ?? [];
  const policy = (env: Env) => ({ authorize: (p: Principal) => authorize(p, env) });
  const tokens = (env: Env) =>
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
              (item) =>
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
    );
  const config: OAuthProviderOptions<Env> = {
    ...provider,
    apiRoute: resource.pathname,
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
        const issue = !!configure && url.pathname === resource.pathname.replace(/\/$/, '') + '/tokens';
        if (url.origin !== resource.origin || (!issue && url.pathname !== resource.pathname))
          return new Response(null, { status: 404 });
        const { auth, props } = ctx as typeof ctx & { auth: OAuthResourceAuth };
        try {
          // The SDK sets userId only for native grants. External credentials
          // carry the verified token record from resolveExternalToken.
          let identity: Identity;
          if (auth.userId) {
            const { tenantId, venueId, grantId } = props as Pick<Principal, 'tenantId' | 'venueId'> & {
              grantId?: string;
            };
            identity = {
              principal: { userId: auth.userId, tenantId, venueId },
              scopes: auth.scope,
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
          const access = await grant(policy(env), identity, required);
          if (access instanceof Response) return access;
          return mcp.handle(request, access);
        } catch {
          return new Response('Authorization unavailable', { status: 503 });
        }
      },
    },
  };
  return new OAuthProvider<Env>(config);
}
