import { owner } from './request.js';

export interface AgentAuth<P, C extends object> {
  session(principal: P): {
    scope: readonly string[];
    billingScope: readonly string[];
    authorize(): Promise<{
      context: C;
      permissions: readonly string[];
      accessVersion: string;
      credentialVersion: string;
    } | null>;
  };
}

// Bind identity once. Neither application services nor permission grants live on a thread.
export function bindIdentity(
  identity: { scope?: readonly string[]; principal?: unknown },
  auth: AgentAuth<unknown, object> | undefined,
  select: (permissions: readonly string[]) => string[],
) {
  if (!auth) {
    if ('principal' in identity) throw new TypeError('A principal requires auth');
    const scope = owner(identity);
    return { scope, billingScope: scope, authorize: undefined };
  }
  const { principal } = identity;
  if ('scope' in identity || !principal) throw new TypeError('Supply a trusted principal instead of scope');
  const session = auth.session(principal);
  const scope = owner({ scope: session.scope });
  const billingScope = owner({ scope: session.billingScope });
  return {
    scope,
    billingScope,
    async authorize(lock: string) {
      const access = await session.authorize();
      if (!access) return null;
      const { accessVersion, credentialVersion, permissions, context } = access;
      if (
        !context ||
        typeof context !== 'object' ||
        !Array.isArray(permissions) ||
        typeof accessVersion !== 'string' ||
        !accessVersion.trim() ||
        typeof credentialVersion !== 'string' ||
        !credentialVersion.trim()
      )
        throw new TypeError('Invalid authorization result');
      const granted = [...new Set<string>(permissions)].sort();
      const allowedTools = select(granted).sort();
      // Membership changes can restart a local access counter. Billing stays independent.
      const key = JSON.stringify({
        lock,
        accessVersion,
        credentialVersion,
        permissions: granted,
        tools: allowedTools,
      });
      return { key, allowedTools, context };
    },
  };
}
