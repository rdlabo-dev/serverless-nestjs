import { personalTokens, type TokenOptions } from './tokens.js';
import { grant, session, type Identity, type Policy, type Principal } from './policy.js';
export type { PersonalToken, TokenStore, TokenOptions, TokenInput, Delegation } from './tokens.js';
export type { Identity, Access, Policy, Principal } from './policy.js';

export interface OAuthVerifier {
  issuer: string;
  /** Use the issuer SDK to validate signature, issuer, expiration and resource. */
  verify(token: string, resource: string): Promise<Identity | null>;
}
export type AuthOptions<C extends object, P extends string = string> = Policy<C, P> &
  Partial<TokenOptions> & {
    resource?: string;
    oauth?: OAuthVerifier;
  };

function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new TypeError('Expected an HTTPS endpoint without credentials, query or fragment');
  return url;
}

type PersonalTokens = Pick<ReturnType<typeof personalTokens>, 'issue' | 'list' | 'revoke'>;
export interface Auth<C extends object> {
  session(principal: Principal): ReturnType<typeof session<C>>;
  tokens: PersonalTokens | undefined;
  metadataUrl: string | undefined;
  metadata(): Response;
  authenticate(request: Request): Promise<{ context: C; permissions: readonly string[] } | Response>;
  issueToken(request: Request): Promise<Response>;
}

export function createAuth<C extends object, P extends string = string>(
  options: AuthOptions<C, P> & TokenOptions,
): Auth<C> & { tokens: PersonalTokens };
export function createAuth<C extends object, P extends string = string>(options: AuthOptions<C, P>): Auth<C>;
export function createAuth<C extends object>(options: AuthOptions<C>): Auth<C> {
  const { storage, oauth, resource } = options;
  if ((storage || oauth) && !resource) throw new TypeError('Supply an MCP resource URL');
  const url = resource && endpoint(resource);
  if (oauth) endpoint(oauth.issuer);
  const metadata =
    url && oauth
      ? new URL('/.well-known/oauth-protected-resource' + (url.pathname === '/' ? '' : url.pathname), url)
      : undefined;
  const tokens =
    storage && resource
      ? personalTokens({ storage, activeScopes: options.activeScopes?.bind(options) }, resource, options)
      : undefined;
  const challenge = metadata ? 'Bearer resource_metadata="' + metadata.href + '"' : 'Bearer';
  const unauthorized = () => new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': challenge } });
  async function handle(request: Request, issue: true): Promise<Response>;
  async function handle(request: Request, issue: false): ReturnType<Auth<C>['authenticate']>;
  async function handle(request: Request, issue: boolean) {
    if (!url || !resource) return unauthorized();
    const target = new URL(request.url);
    const path = issue ? url.pathname.replace(/\/$/, '') + '/tokens' : url.pathname;
    if (target.origin !== url.origin || target.pathname !== path) return unauthorized();
    const [scheme, secret, extra] = (request.headers.get('authorization') ?? '').split(' ');
    if (scheme.toLowerCase() !== 'bearer' || !secret || extra !== undefined) return unauthorized();
    try {
      const pat = tokens && secret.startsWith('ai_pat_');
      if (issue && pat) return new Response('Forbidden', { status: 403 });
      const identity = pat ? await tokens?.verify(secret) : await oauth?.verify(secret, resource);
      if (!identity) return unauthorized();
      if (issue) return tokens ? await tokens.delegate(request, identity) : new Response(null, { status: 403 });
      return await grant(options, identity);
    } catch {
      return new Response('Authorization unavailable', { status: 503 });
    }
  }
  return {
    session: (principal) => session(options, principal),
    tokens: tokens && { issue: tokens.issue, list: tokens.list, revoke: tokens.revoke },
    metadataUrl: metadata?.href,
    metadata() {
      if (!oauth) return new Response(null, { status: 404 });
      return Response.json({ resource, authorization_servers: [oauth.issuer], bearer_methods_supported: ['header'] });
    },
    authenticate: (request) => handle(request, false),
    issueToken: (request) => handle(request, true),
  };
}
