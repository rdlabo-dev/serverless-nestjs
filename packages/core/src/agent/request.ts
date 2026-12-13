import { accountStore, type AssistantStorage } from '../conversation/store.js';
import { memoryBudgetStore, tokenAllowance, type TokenAllowance } from '../usage/budget.js';
import { checkBudget } from '../usage/limits.js';

type AccountOptions<T> = T extends TokenAllowance ? Omit<T, 'scope'> & { accountId?: string; scope?: never } : never;
export type BudgetOptions = AccountOptions<TokenAllowance>;

// Snapshot public fields explicitly so prototype accessors cannot drop the opening balance.
export function allowanceOptions(budget: BudgetOptions, defaultScope?: string): TokenAllowance {
  const { accountId, limitTokens, monthlyTokens, store, usedTokens, maxTurnTokens } = budget;
  const base = {
    scope: accountId ?? defaultScope,
    store,
    usedTokens,
    maxTurnTokens,
    holdTtlMs: budget.holdTtlMs,
    now: budget.now,
  };
  if (limitTokens !== undefined && monthlyTokens !== undefined)
    throw new TypeError('Choose either limitTokens or monthlyTokens');
  return limitTokens === undefined ? { ...base, monthlyTokens } : { ...base, limitTokens };
}

export interface ThreadOptions {
  /** Stable owner partition. Always set this from authentication on a shared server. */
  scope?: readonly string[];
}
export type ExecutionOptions<C extends object = object, Name extends string = string> = {
  /** An empty list denies every application tool. Omit only for a trusted catalog. */
  allowedTools?: readonly Name[];
  budget?: BudgetOptions | undefined;
  signal?: AbortSignal;
} & (object extends C ? { context?: C } : { context: C });
export type ThreadRunOptions<C extends object = object, Name extends string = string> = ExecutionOptions<C, Name> & {
  threadId?: never;
  scope?: never;
};
export type RunOptions<C extends object = object, Name extends string = string> = ExecutionOptions<C, Name> &
  ThreadOptions & {
    /** Omit for a new chat. Unknown IDs never start a replacement conversation. */
    threadId?: string | undefined;
  };
export interface ResolvedRequest {
  context?: object;
  allowedTools?: readonly string[];
  allowance?: ReturnType<typeof tokenAllowance>;
  signal?: AbortSignal;
}

export function owner(options: ThreadOptions) {
  if (!('scope' in options)) return undefined;
  if (!Array.isArray(options.scope) || !options.scope.length) throw new TypeError('Expected a nonempty thread scope');
  const scope: string[] = [...options.scope];
  for (const part of scope)
    if (typeof part !== 'string' || !part.trim()) throw new TypeError('Invalid thread scope component');
  return scope;
}

export function requestScope(options: { storage?: AssistantStorage; budget?: unknown }, registered: readonly string[]) {
  const accounts = memoryBudgetStore();
  function permissions(value: unknown) {
    if (!Array.isArray(value)) throw new TypeError('Expected an allowedTools array');
    const names: string[] = [];
    for (const name of value) {
      if (typeof name !== 'string' || !registered.includes(name)) throw new TypeError('Unknown tool in allowedTools');
      if (!names.includes(name)) names.push(name);
    }
    return names.length === registered.length ? registered : names.sort();
  }
  return (session: ExecutionOptions, scope?: readonly string[]): ResolvedRequest => {
    if ('state' in session || 'save' in session)
      throw new TypeError('Use storage.conversations to persist a conversation');
    const { context, budget, signal } = session;
    if ('context' in session && (!context || typeof context !== 'object' || Array.isArray(context)))
      throw new TypeError('Expected a private request context');
    if (budget !== undefined && options.budget !== undefined) throw new TypeError('Supply one budget per turn');
    checkBudget(budget);
    if (budget && ('reserve' in budget || 'scope' in budget))
      throw new TypeError('Use a token allowance with accountId');
    const account = budget && accountStore(allowanceOptions(budget, JSON.stringify(scope ?? [])), options.storage);
    const allowance =
      account &&
      tokenAllowance({
        ...account,
        store: account.store ?? accounts,
      });
    const allowedTools = 'allowedTools' in session ? permissions(session.allowedTools) : undefined;
    return { context, signal, allowedTools, allowance };
  };
}
