import { scopeGrant } from '@agent-inside/core/access';

/** Server-verified identity. Use null only for explicitly tenant-wide access. */
export interface Principal {
  readonly userId: string;
  readonly tenantId: string;
  readonly scopeId: string | null;
}

/** Captures the principal, scopes and credential version granted at consent or token issuance. */
export interface Identity {
  restriction?: string;
  /** Captured at consent or issuance. */
  credentialVersion: string;
  principal: Principal;
  scopes: readonly string[];
  clientId?: string;
  grantId?: string;
  /** Unix milliseconds. Required to delegate a token. */
  expiresAt?: number;
}

/** Describes current access for a principal. Only scopes shared with the presented credential remain effective. */
export interface Access<C extends object, P extends string = string> {
  context: C;
  scopes?: readonly P[];
  /** Change on visibility changes. Never reuse within a credential lifetime. */
  accessVersion: string;
  /** Stable across role changes, unique per membership. Defaults to accessVersion. */
  credentialVersion?: string;
}
/** Narrows the tool context to a selected restriction. Return null from `apply` to deny access. */
export interface Restrictions<C extends object> {
  /** Narrow the context to the requested restriction or return null to deny it. */
  apply(context: C, value: string, effective: readonly string[]): C | null;
  /** Required only to delegate a different restriction. Unknown subsets are refused. */
  contains?(parent: string, child: string): boolean;
}

export function restrict<C extends object>(
  policy: Restrictions<C> | undefined,
  context: C,
  value: string | undefined,
  effective: readonly string[],
): C | null {
  if (value === undefined) return context;
  if (!policy || !validId(value)) return null;
  const limited = policy.apply(context, value, effective);
  return limited && typeof limited === 'object' && !('then' in limited) ? limited : null;
}

// Existing unselected grants keep working. Every new grant must meet today's selection policy.
export function validSelection<C extends object>(
  policy: Restrictions<C> | undefined,
  context: C,
  value: unknown,
  effective: readonly string[],
): boolean {
  return policy === undefined
    ? value === undefined
    : typeof value === 'string' && restrict(policy, context, value, effective) !== null;
}

/** Resolves current access for a verified principal. Return null from `authorize` when access has been revoked. */
export interface Policy<C extends object, P extends string = string> {
  restrictions?: Restrictions<C>;

  /** Resolve current access for the principal or return null to deny it. */
  authorize(principal: Principal): Promise<Access<C, NoInfer<P>> | null>;
}

export function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
export function validScopes(scopes: unknown): scopes is readonly string[] {
  return Array.isArray(scopes) && Array.from(scopes).every(validId);
}

export function snapshot({ userId, tenantId, scopeId }: Principal): Principal {
  if (!validId(userId) || !validId(tenantId) || !(scopeId === null || validId(scopeId)))
    throw new TypeError('Expected userId, tenantId and an explicit scopeId or null');
  return Object.freeze({ userId, tenantId, scopeId });
}

export function knownKeys(value: object, keys: readonly string[]) {
  for (
    let current: object | null = value;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (current !== value && key === 'constructor') continue;
      if (!keys.includes(key)) return false;
    }
  }
  return true;
}
export async function resolveAccess<C extends object>(policy: Policy<C>, input: Principal) {
  const principal = snapshot(input);

  const access = await policy.authorize(principal);
  if (!access) return null;
  const { context, scopes = [], accessVersion, credentialVersion = accessVersion } = access;
  if (
    !context ||
    typeof context !== 'object' ||
    !knownKeys(access, ['context', 'scopes', 'accessVersion', 'credentialVersion']) ||
    !validScopes(scopes) ||
    !validId(accessVersion) ||
    !validId(credentialVersion)
  )
    throw new TypeError('Invalid application access');
  return { context, scopes: [...new Set(scopes)], accessVersion, credentialVersion };
}

export async function grant<C extends object>(
  policy: Policy<C>,
  identity: Identity,
  challenge: string,
  required: readonly string[] = [],
) {
  if (
    !validScopes(identity.scopes) ||
    (identity.expiresAt !== undefined &&
      (!Number.isSafeInteger(identity.expiresAt) || identity.expiresAt <= Date.now()))
  )
    return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': challenge } });
  const scopes = new Set(identity.scopes);
  if (!required.every(scope => scopes.has(scope))) return new Response('Forbidden', { status: 403 });
  try {
    const access = await resolveAccess(policy, identity.principal);
    if (!access || access.credentialVersion !== identity.credentialVersion)
      return new Response('Forbidden', { status: 403 });
    const { scopes: effective } = scopeGrant({ current: access.scopes, scopes: identity.scopes });
    const context = restrict(policy.restrictions, access.context, identity.restriction, effective);
    return context
      ? {
          context,
          scopes: effective,
          accessVersion: JSON.stringify([
            snapshot(identity.principal),
            access.accessVersion,
            access.credentialVersion,
            identity.restriction,
            [...effective].sort(),
          ]),
        }
      : new Response('Forbidden', { status: 403 });
  } catch {
    return new Response('Authorization unavailable', { status: 503 });
  }
}

// An older server that does not understand restrictions must reject these
// credentials, even when the user's memberships have not changed.
const restrictedPrefix = 'restricted-v1:';
export function storedVersion(version: string, restriction?: string) {
  return restriction === undefined ? version : restrictedPrefix + version;
}
export function readVersion(version: string, restriction?: string) {
  if (restriction === undefined) return version;
  if (!validId(version) || !version.startsWith(restrictedPrefix)) return '';
  return version.slice(restrictedPrefix.length);
}
