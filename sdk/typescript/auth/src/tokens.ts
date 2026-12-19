import { scopeGrant, tokenIssueScope } from '@agent-inside/core/access';
import {
  resolveAccess,
  restrict,
  validSelection,
  storedVersion,
  readVersion,
  snapshot,
  validId,
  validScopes,
  type Policy,
  type Principal,
  type Identity,
} from './policy.js';

/** Identifies the parent OAuth grant to recheck when a delegated token is used. */
interface Delegation {
  readonly grantId: string;
  readonly clientId: string;
  readonly principal: Principal;
}
/** Configures personal token storage and optional checks against the current OAuth grant. */
export interface TokenOptions {
  storage: TokenStore;
  /** Return null on revocation. Resolve against the issuer's current grant for this exact principal and client. */
  activeScopes?(parent: Delegation): Promise<readonly string[] | null>;
}

/** Requests a personal token for one principal with a nonempty scope set that excludes token issuance. */
export interface TokenInput {
  restriction?: string;
  principal: Principal;
  scopes: readonly string[];
  label: string;
  /** Unix milliseconds, or explicit null for a personal token without time-based expiry. */
  expiresAt: number | null;
}

/** Stored credential metadata, including the owning resource and any parent OAuth grant. */
export interface PersonalToken extends TokenInput {
  lastUsedAt?: number;
  credentialVersion: string;
  /** SHA-256 digest. The bearer secret is returned only at issuance. */
  id: string;
  resource: string;
  parent?: Delegation;
}

/** Persists personal tokens by digest and lists credentials for the specified principal. */
export interface TokenStore {
  /** Look up a personal token by ID. */
  get(id: string): Promise<PersonalToken | undefined>;
  /** Persist the personal token record. */
  put(token: PersonalToken): Promise<void>;
  /** Revoke a personal token by ID. */
  delete(id: string): Promise<void>;
  /** List the personal tokens belonging to this principal. */
  list(principal: Principal): Promise<readonly PersonalToken[]>;
}

async function digest(secret: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function validRequest(input: TokenInput) {
  return (
    validId(input.label) &&
    (input.expiresAt === null || (Number.isSafeInteger(input.expiresAt) && input.expiresAt > Date.now())) &&
    validScopes(input.scopes) &&
    input.scopes.length > 0 &&
    !input.scopes.includes(tokenIssueScope)
  );
}

export function ownsToken(token: PersonalToken, owner: Principal, resource: string) {
  return (
    token.resource === resource &&
    token.principal.userId === owner.userId &&
    token.principal.tenantId === owner.tenantId &&
    token.principal.scopeId === owner.scopeId
  );
}

export function personalTokens<C extends object>(options: TokenOptions, resource: string, policy: Policy<C>) {
  const { storage } = options;
  async function mint(input: TokenInput, credentialVersion: string, parent?: Delegation) {
    const secret = 'ai_pat_' + crypto.randomUUID() + crypto.randomUUID();
    const id = await digest(secret);
    await storage.put({
      ...input,
      credentialVersion: storedVersion(credentialVersion, input.restriction),
      id,
      resource,
      parent,
    });
    return { id, secret };
  }

  async function active(parent: Delegation, scopes: readonly string[]) {
    const current = await options.activeScopes?.(parent);
    return validScopes(current) && scopeGrant({ current, scopes: current, requested: scopes }).canIssue;
  }

  return {
    /** Issue a personal token within the current grant and selected restrictions. */
    async issue({ principal, scopes, label, expiresAt, restriction }: TokenInput) {
      if (!validScopes(scopes)) throw new TypeError('Invalid personal token');
      const input = {
        ...(restriction !== undefined && { restriction }),
        principal: snapshot(principal),
        scopes: [...scopes],
        label,
        expiresAt,
      };
      if (!validRequest(input)) throw new TypeError('Invalid personal token');
      const access = await resolveAccess(policy, input.principal);
      if (!access || !scopeGrant({ current: access.scopes, scopes: access.scopes, requested: input.scopes }).canIssue)
        throw new TypeError('Invalid token scopes');
      if (!validSelection(policy.restrictions, access.context, restriction, input.scopes))
        throw new TypeError('Invalid token restriction');
      return mint(input, access.credentialVersion);
    },
    /** List personal tokens for this principal and resource. */
    async list(principal: Principal) {
      const owner = snapshot(principal);
      return (await storage.list(owner)).filter(t => ownsToken(t, owner, resource));
    },
    /** Remove a token only when it belongs to this principal and resource. */
    async revoke(principal: Principal, id: string) {
      const owner = snapshot(principal);
      const token = await storage.get(id);
      if (token && ownsToken(token, owner, resource)) await storage.delete(id);
    },
    async verify(secret: string) {
      const id = await digest(secret);
      const token = await storage.get(id);
      if (
        !token ||
        !validId(token.credentialVersion) ||
        token.id !== id ||
        token.resource !== resource ||
        !validRequest(token)
      )
        return;
      if (
        token.parent &&
        (token.expiresAt === null ||
          !ownsToken(token, token.parent.principal, resource) ||
          !(await active(token.parent, token.scopes)))
      )
        return;
      return {
        ...token,
        credentialVersion: readVersion(token.credentialVersion, token.restriction),
        expiresAt: token.expiresAt ?? undefined,
      };
    },
    /** A separate, opt-in credential management operation. Never registered as a model tool. */
    async delegate(request: Request, identity: Identity, required: readonly string[] = []): Promise<Response> {
      const denied = () => new Response('Forbidden', { status: 403 });
      if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      const { clientId, grantId, expiresAt, scopes } = identity;
      if (
        !options.activeScopes ||
        !validId(clientId) ||
        !validId(grantId) ||
        !expiresAt ||
        !Number.isSafeInteger(expiresAt) ||
        !validScopes(scopes) ||
        !scopes.includes(tokenIssueScope)
      )
        return denied();
      const principal = snapshot(identity.principal);
      const parent = { principal, clientId, grantId };
      const body = (await request.json().catch(() => null)) as Partial<TokenInput> | null;
      if (
        !body ||
        Object.keys(body).some(k => !['label', 'scopes', 'expiresAt', 'restriction'].includes(k)) ||
        (body.restriction !== undefined && !validId(body.restriction)) ||
        !validScopes(body.scopes) ||
        !validId(body.label) ||
        typeof body.expiresAt !== 'number'
      )
        return new Response('Invalid token request', { status: 400 });
      const restriction = body.restriction ?? identity.restriction;
      const input = {
        ...(restriction !== undefined && { restriction }),
        principal,
        label: body.label,
        scopes: body.scopes,
        expiresAt: body.expiresAt,
      };
      if (!validRequest(input)) return denied();
      const access = await resolveAccess(policy, principal);
      if (!access || access.credentialVersion !== identity.credentialVersion) return denied();
      const activeScopes = await options.activeScopes(parent);
      if (!validScopes(activeScopes)) return denied();
      const grant = scopeGrant({
        current: access.scopes,
        scopes,
        requested: input.scopes,
        delegation: {
          active: activeScopes,
          required,
          expiresAt: input.expiresAt,
          parentExpiresAt: expiresAt,
        },
      });
      if (!grant.canDelegate) return denied();
      const parentScopes = grant.scopes;
      if (
        !restrict(policy.restrictions, access.context, identity.restriction, parentScopes) ||
        !validSelection(policy.restrictions, access.context, restriction, input.scopes)
      )
        return denied();
      if (
        identity.restriction !== undefined &&
        restriction !== undefined &&
        restriction !== identity.restriction &&
        policy.restrictions?.contains?.(identity.restriction, restriction) !== true
      )
        return denied();
      return Response.json(await mint(input, access.credentialVersion, parent), {
        status: 201,
        headers: { 'Cache-Control': 'no-store' },
      });
    },
  };
}
