import type { StateStore } from '../conversation/thread-store.js';
import type { ThreadState } from '../conversation/thread-state.js';
import type { ResolvedRequest } from './request.js';
import { owner } from './request.js';

export class AccessRevoked extends Error {}

export interface AgentAuth<P, C extends object> {
  isPermission?(value: string): boolean;
  session(principal: P): {
    scope: readonly string[];
    /** Defaults to scope. Supply a separate stable account when sharing a budget across owners. */
    billingScope?: readonly string[];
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
  select: (permissions: readonly string[], context: object) => string[],
) {
  if (!auth) {
    if ('principal' in identity) throw new TypeError('A principal requires auth');
    const scope = owner(identity);
    return { scope, billingScope: scope, authorize: undefined };
  }
  const { principal } = identity;
  if ('scope' in identity || principal === undefined || principal === null)
    throw new TypeError('Supply a trusted principal instead of scope');
  const session = auth.session(principal);
  const scope = owner({ scope: session.scope });
  const account = session.billingScope;
  const billingScope = account === undefined ? scope : owner({ scope: account });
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
      const allowedTools = select(granted, context).sort();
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

export interface AuthorizedThread extends Pick<ResolvedRequest, 'signal' | 'budgetScope' | 'context' | 'allowedTools'> {
  key: string;
  state?: ThreadState;
}

// Call inside serialize. The queue identity stays stable while membership may change.
export async function loadAuthorized(
  store: StateStore | undefined,
  lock: string,
  authorize: ReturnType<typeof bindIdentity>['authorize'],
  request: ResolvedRequest,
): Promise<AuthorizedThread | null> {
  const { signal, budgetScope } = request;
  signal?.throwIfAborted();
  const access = await authorize?.(lock);
  signal?.throwIfAborted();
  if (access === null) return null;
  const key = access?.key ?? lock;
  const state = await store?.load(key);
  signal?.throwIfAborted();
  return {
    key,
    state,
    signal,
    budgetScope,
    context: access?.context ?? request.context,
    allowedTools: access?.allowedTools ?? request.allowedTools,
  };
}
