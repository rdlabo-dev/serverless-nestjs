export { defineRestrictions } from './restrictions.js';
import { resourceRoutes } from './resource-routes.js';
import { personalTokens, type TokenOptions } from './tokens.js';
import { grant, type Identity, type Policy } from './policy.js';
export type { PersonalToken, TokenStore, TokenOptions, TokenInput, Delegation } from './tokens.js';
export type { Identity, Access, Policy, Principal, Restrictions } from './policy.js';

/** Verifies OAuth bearer tokens for the requested resource and returns the identity recorded at consent. */
export interface OAuthVerifier {
  issuer: string;
  /** Use the issuer SDK to validate signature, issuer, expiration and resource. */
  verify(token: string, resource: string): Promise<Identity | null>;
}
/** Configures an HTTPS resource with a personal token store, an OAuth verifier, or both. */
export type AuthOptions<C extends object, P extends string = string> = Policy<C, P> &
  (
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
/** Authenticates resource requests and exposes handlers for OAuth metadata and delegated token issuance. */
export interface ResourceAuth<C extends object> {
  tokens: PersonalTokens | undefined;
  metadataUrl: string | undefined;
  /** Return the protected resource metadata response. */
  metadata(): Response;
  /** Resolve request credentials into access or an authentication challenge. */
  authenticate(request: Request): Promise<{ context: C; scopes: readonly string[]; accessVersion: string } | Response>;
  /** Handle a token issuance request. */
  issueToken(request: Request): Promise<Response>;
}

/**
 * Creates a bearer authenticator with personal token management.
 * Apply the returned scopes to the tool context before MCP dispatch.
 */
export function createAuth<C extends object, P extends string = string>(
  options: AuthOptions<C, P> & TokenOptions,
): ResourceAuth<C> & { tokens: PersonalTokens };
/**
 * Creates a resource authenticator for OAuth or personal tokens.
 * Apply the returned scopes to the tool context before MCP dispatch.
 */
export function createAuth<C extends object, P extends string = string>(
  options: AuthOptions<C, P> & { resource: string },
): ResourceAuth<C>;
export function createAuth<C extends object>(options: AuthOptions<C>): ResourceAuth<C> {
  const { storage, oauth, resource, authorize, activeScopes } = options;
  if ('permissions' in options) throw new TypeError('Use enabled on the tool');
  if (typeof authorize !== 'function') throw new TypeError('Expected an authorize function');

  if (activeScopes !== undefined && typeof activeScopes !== 'function')
    throw new TypeError('Expected an activeScopes function');
  if (storage !== undefined) {
    for (const key of ['get', 'put', 'delete', 'list'] as const)
      if (typeof storage?.[key] !== 'function') throw new TypeError('Expected storage.' + key);
  }
  if (oauth !== undefined && typeof oauth?.verify !== 'function') throw new TypeError('Expected oauth.verify');

  const policy: Policy<C> = {
    restrictions: options.restrictions,
    authorize: authorize.bind(options),
  };
  if (activeScopes !== undefined && (!storage || !oauth)) throw new TypeError('Delegation requires storage and OAuth');
  if (!storage && !oauth) throw new TypeError('An MCP resource requires storage or OAuth');
  if (!resource) throw new TypeError('Supply an MCP resource URL');
  const url = endpoint(resource);
  if (oauth) endpoint(oauth.issuer);
  const routes = resourceRoutes(url);
  const metadata = oauth ? new URL(routes.resourceMetadata, url) : undefined;
  const tokens = storage
    ? personalTokens({ storage, activeScopes: activeScopes?.bind(options) }, resource, policy)
    : undefined;
  const challenge = metadata ? 'Bearer resource_metadata="' + metadata.href + '"' : 'Bearer';
  const unauthorized = () => new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': challenge } });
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
        status: 400,
        headers: { 'WWW-Authenticate': challenge + (metadata ? ', ' : ' ') + 'error="invalid_request"' },
      });
    try {
      const pat = tokens && secret.startsWith('ai_pat_');
      if (issue && pat) return new Response('Forbidden', { status: 403 });
      const identity = pat ? await tokens?.verify(secret) : await oauth?.verify(secret, resource);
      if (!identity) return unauthorized();
      if (issue) return tokens ? await tokens.delegate(request, identity) : new Response(null, { status: 403 });
      return await grant(policy, identity, challenge);
    } catch {
      return new Response('Authorization unavailable', { status: 503 });
    }
  }
  return {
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
    authenticate: request => handle(request, false),
    issueToken: request => handle(request, true),
  };
}
