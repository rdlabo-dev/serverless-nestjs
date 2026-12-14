/** Server-verified identity. Use null only for explicitly tenant-wide access. */
export interface Principal {
  readonly userId: string;
  readonly tenantId: string;
  readonly scopeId: string | null;
}

export interface Identity {
  /** Captured at consent or issuance. */
  credentialVersion: string;
  principal: Principal;
  scopes: readonly string[];
  clientId?: string;
  grantId?: string;
  /** Unix milliseconds. Required to delegate a token. */
  expiresAt?: number;
}

export interface Access<C extends object, P extends string = string> {
  context: C;
  permissions: readonly P[];
  /** Change on visibility changes. Never reuse within a credential lifetime. */
  accessVersion: string;
  /** Stable across role changes, unique per membership. Defaults to accessVersion. */
  credentialVersion?: string;
}
export interface Policy<C extends object, P extends string = string> {
  /** Application vocabulary, never a grant by itself. */
  permissions?: { isPermission(value: string): value is P };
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

export function session<C extends object>(policy: Policy<C>, input: Principal) {
  const principal = snapshot(input);
  const { tenantId, userId, scopeId } = principal;
  return {
    scope: ['principal', tenantId, userId, JSON.stringify(scopeId)],
    billingScope: ['principal', tenantId, userId],
    async authorize() {
      const access = await policy.authorize(principal);
      if (!access) return null;
      const { context, permissions, accessVersion, credentialVersion = accessVersion } = access;
      if (
        !context ||
        typeof context !== 'object' ||
        !validScopes(permissions) ||
        !validId(accessVersion) ||
        !validId(credentialVersion)
      )
        throw new TypeError('Invalid application access');
      const catalog = policy.permissions;
      const granted =
        catalog === undefined ? permissions : permissions.filter((name) => catalog.isPermission(name) === true);
      return { context, permissions: [...new Set(granted)], accessVersion, credentialVersion };
    },
  };
}

export async function grant<C extends object>(policy: Policy<C>, identity: Identity, required: readonly string[] = []) {
  if (
    !validScopes(identity.scopes) ||
    (identity.expiresAt !== undefined &&
      (!Number.isSafeInteger(identity.expiresAt) || identity.expiresAt <= Date.now()))
  )
    return new Response('Unauthorized', { status: 401 });
  const scopes = new Set(identity.scopes);
  if (!required.every((scope) => scopes.has(scope))) return new Response('Forbidden', { status: 403 });
  try {
    const access = await session(policy, identity.principal).authorize();
    if (!access || access.credentialVersion !== identity.credentialVersion)
      return new Response('Forbidden', { status: 403 });
    return { context: access.context, permissions: access.permissions.filter((name) => scopes.has(name)) };
  } catch {
    return new Response('Authorization unavailable', { status: 503 });
  }
}
