export { defineRestrictions } from './restrictions.js';
import { resourceRoutes } from './resource-routes.js';
import { personalTokens, type TokenOptions } from './tokens.js';
import { grant, session, type Identity, type Policy, type Principal } from './policy.js';
export type { PersonalToken, TokenStore, TokenOptions, TokenInput, Delegation } from './tokens.js';
export type { Identity, Access, Policy, Principal, Restrictions } from './policy.js';

export interface OAuthVerifier {
  issuer: string;
  /** Use the issuer SDK to validate signature, issuer, expiration and resource. */
  verify(token: string, resource: string): Promise<Identity | null>;
}
export type AuthOptions<C extends object, P extends string = string> = Policy<C, P> &
  (
    | { resource?: never; storage?: never; oauth?: never; activeScopes?: never }
    | { resource: string; storage: TokenOptions['storage']; oauth?: never; activeScopes?: never }
    | { resource: string; oauth: OAuthVerifier; storage?: never; activeScopes?: never }
    | ({ resource: string; oauth: OAuthVerifier } & TokenOptions)
  );

function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new TypeError('Expected an HTTPS endpoint without credentials, query or fragment');
  return url;
}

type PersonalTokens = Pick<ReturnType<typeof personalTokens>, 'issue' | 'list' | 'revoke'>;
export interface Auth<C extends object> {
  isPermission?(value: string): boolean;
  session(principal: Principal): ReturnType<typeof session<C>>;
}
export interface ResourceAuth<C extends object> extends Auth<C> {
  tokens: PersonalTokens | undefined;
  metadataUrl: string | undefined;
  metadata(): Response;
  authenticate(request: Request): Promise<{ context: C; permissions: readonly string[] } | Response>;
  issueToken(request: Request): Promise<Response>;
}

export function createAuth<C extends object, P extends string = string>(
  options: AuthOptions<C, P> & TokenOptions,
): ResourceAuth<C> & { tokens: PersonalTokens };
export function createAuth<C extends object, P extends string = string>(
  options: AuthOptions<C, P> & { resource: string },
): ResourceAuth<C>;
export function createAuth<C extends object, P extends string = string>(options: AuthOptions<C, P>): Auth<C>;
export function createAuth<C extends object>(options: AuthOptions<C>): Auth<C> | ResourceAuth<C> {
  const { storage, oauth, resource, authorize, activeScopes, permissions } = options;
  const isPermission = permissions?.isPermission;
  if (typeof authorize !== 'function') throw new TypeError('Expected an authorize function');
  if (permissions !== undefined && typeof isPermission !== 'function')
    throw new TypeError('Expected permissions.isPermission');
  if (activeScopes !== undefined && typeof activeScopes !== 'function')
    throw new TypeError('Expected an activeScopes function');
  if (storage !== undefined) {
    for (const key of ['get', 'put', 'delete', 'list'] as const)
      if (typeof storage?.[key] !== 'function') throw new TypeError('Expected storage.' + key);
  }
  if (oauth !== undefined && typeof oauth?.verify !== 'function')
    throw new TypeError('Expected oauth.verify');
  const catalog = isPermission && { isPermission: isPermission.bind(permissions) };
  const policy: Policy<C> = {
    restrictions: options.restrictions,
    authorize: authorize.bind(options),
    permissions: catalog,
  };
  const identity: Auth<C> = {
    ...catalog,
    session: (principal) => session(policy, principal),
  };
  if (activeScopes !== undefined && (!storage || !oauth))
    throw new TypeError('Delegation requires storage and OAuth');
  if (!storage && !oauth) {
    if (resource !== undefined) throw new TypeError('An MCP resource requires storage or OAuth');
    return identity;
  }
  if (!resource) throw new TypeError('Supply an MCP resource URL');
  const url = endpoint(resource);
  if (oauth) endpoint(oauth.issuer);
  const routes = resourceRoutes(url);
  const metadata = oauth ? new URL(routes.resourceMetadata, url) : undefined;
  const tokens = storage
    ? personalTokens({ storage, activeScopes: activeScopes?.bind(options) }, resource, policy)
    : undefined;
  const challenge = metadata ? 'Bearer resource_metadata="' + metadata.href + '"' : 'Bearer';
  const unauthorized = () =>
    new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': challenge } });
  async function handle(request: Request, issue: true): Promise<Response>;
  async function handle(request: Request, issue: false): ReturnType<ResourceAuth<C>['authenticate']>;
  async function handle(request: Request, issue: boolean) {
    const target = new URL(request.url);
    const path = issue ? routes.issue : routes.resource;
    if (target.origin !== url.origin || target.pathname !== path) return unauthorized();
    const header = request.headers.get('authorization');
    if (!header || !/^Bearer(?:\s|$)/i.test(header)) return unauthorized();
    const secret = /^Bearer +([^,\s]+)$/i.exec(header)?.[1];
    if (!secret)
      return new Response('Bad Request', {
        status: 400, headers: { 'WWW-Authenticate': challenge + (metadata ? ', ' : ' ') + 'error="invalid_request"' },
      });
    try {
      const pat = tokens && secret.startsWith('ai_pat_');
      if (issue && pat) return new Response('Forbidden', { status: 403 });
      const identity = pat ? await tokens?.verify(secret) : await oauth?.verify(secret, resource);
      if (!identity) return unauthorized();
      if (issue)
        return tokens ? await tokens.delegate(request, identity) : new Response(null, { status: 403 });
      return await grant(policy, identity, challenge);
    } catch {
      return new Response('Authorization unavailable', { status: 503 });
    }
  }
  return {
    ...identity,
    tokens: tokens && { issue: tokens.issue, list: tokens.list, revoke: tokens.revoke },
    metadataUrl: metadata?.href,
    metadata() {
      if (!oauth) return new Response(null, { status: 404 });
      return Response.json({
        resource,
        authorization_servers: [oauth.issuer],
        bearer_methods_supported: ['header'],
      });
    },
    authenticate: (request) => handle(request, false),
    issueToken: (request) => handle(request, true),
  };
}
