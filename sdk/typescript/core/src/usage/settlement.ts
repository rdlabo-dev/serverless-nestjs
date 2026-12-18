import { recordModelUsage, type ModelHistory } from '../routing/outcomes.js';
import { toolAdmission } from './policy.js';
import { InvalidUsage, type usageLedger } from './accounting.js';
import type { TokenBudget } from '../types/wire.js';
import type { TokenGrant } from './budget.js';
import type { TurnAccounting } from '../types/result.js';

type Ledger = ReturnType<typeof usageLedger>;

export function applyGrant(ledger: Ledger, grant: TokenGrant, budget: unknown) {
  ledger.requireMetering();
  ledger.observation.admitTool = toolAdmission(grant, budget);
  if (grant.grantedTokens !== undefined) ledger.limit(grant.grantedTokens);
}

/** Keep observed work attached to a failed turn, even when settlement itself fails. */
export class TurnError extends Error implements TurnAccounting {
  constructor(
    cause: unknown,
    readonly usage: TurnAccounting['usage'],
    readonly trace: TurnAccounting['trace'] = [],
    readonly budget?: TokenBudget,
  ) {
    super('Assistant turn failed', { cause });
    this.name = 'TurnError';
  }
}

// Execute and settle exactly once. Both transports report the same paid work on failure.
export async function withSettlement<T>(
  ledger: Ledger,
  settle: TokenGrant['settle'] | undefined,
  work: () => Promise<T>,
  unavailable: () => T,
  history?: ModelHistory,
) {
  let outcome: { value: T } | { cause: unknown };
  try {
    outcome = { value: await work() };
  } catch (cause) {
    outcome = { cause };
  }
  const usage = ledger.total();
  let budget: TokenBudget | void;
  try {
    budget = await settle?.(usage);
  } catch (cause) {
    throw new TurnError(cause, usage, ledger.trace());
  }
  // An approval pause also settles the work completed before it.
  if (history) await recordModelUsage(history, ledger.total());
  if ('cause' in outcome) {
    if (!(outcome.cause instanceof InvalidUsage))
      throw new TurnError(outcome.cause, usage, ledger.trace(), budget || undefined);
    return { value: unavailable(), budget };
  }
  return { value: outcome.value, budget };
}

// Lower-level structured handlers receive the original exception for their own error mapping.
export function rethrowCause(error: unknown): never {
  throw error instanceof TurnError ? error.cause : error;
}
