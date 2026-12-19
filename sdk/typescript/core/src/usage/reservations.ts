import { Reservation } from '../loop/abi.js';
import { policy } from '../wasm.js';
import { mergeOutcomes, type Outcomes } from '../routing/outcomes.js';
import type { ReservationOptions } from './budget.js';

/** A temporary reservation of token capacity, identified by its settlement ID and expiration time. */
export interface TokenHold {
  id: string;
  tokens: number;
  /** Holds issued before archival support stay inline for rolling upgrades. */
  createdAt?: number;
  expiresAt: number;
}

// Preserve the existing declaration for unsuccessful reservations across compiler versions.
type Unreserved<S extends 'limit' | 'busy'> = { readonly status: S; id?: undefined; readonly outcomes?: undefined };

interface Account {
  tokens: number;
  reservations: TokenHold[];
  /** Initialize to null or {} to persist routing statistics alongside charges. */
  outcomes?: Outcomes | null;
}

interface LateSettlements {
  save(expired: TokenHold[]): Promise<void>;
  take(id: string): Promise<boolean>;
}

interface Storage<Scope> {
  holdTtlMs?: number;
  /** Lock one scope and period. Persist account mutations and late receipts in the same transaction. */
  update<T>(scope: Scope, period: string, change: (account: Account, late?: LateSettlements) => Promise<T>): Promise<T>;
}

function quantity(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid token count');
  return value;
}

/** Expiry releases capacity. A receipt remains chargeable once until reconciled by the host. */
export function createReservationStore<Scope>({ update, holdTtlMs = 120_000 }: Storage<Scope>) {
  if (!Number.isSafeInteger(holdTtlMs) || holdTtlMs < 1) throw new RangeError('Invalid reservation lifetime');

  return {
    /** Hold tokens within this scope and period or report why the hold failed. */
    reserve(
      scope: Scope,
      period: string,
      tokens: number,
      limit: number,
      priority: 'foreground' | 'background' = 'foreground',
    ) {
      quantity(tokens);
      quantity(limit);
      return update(scope, period, async (row, late) => {
        const now = Date.now();
        quantity(row.tokens);
        for (const hold of row.reservations) {
          quantity(hold.tokens);
          if (!Number.isSafeInteger(hold.expiresAt)) throw new RangeError('Invalid reservation expiry');
        }
        if (late) {
          const expired = row.reservations.filter(r => r.createdAt !== undefined && r.expiresAt <= now);
          if (expired.length) {
            await late.save(expired);
            row.reservations = row.reservations.filter(r => r.createdAt === undefined || r.expiresAt > now);
          }
        }
        const held = row.reservations.reduce((sum, r) => sum + (r.expiresAt > now ? r.tokens : 0), 0);
        // Foreground turns can use the final token. Background work must leave headroom.
        const status = policy().reservation_status(row.tokens, held, tokens, limit, priority === 'background');
        if (status === Reservation.Limit) return { status: 'limit' } as Unreserved<'limit'>;
        if (status === Reservation.Busy) return { status: 'busy' } as Unreserved<'busy'>;
        const id: string = crypto.randomUUID();
        const expiresAt = now + holdTtlMs;
        if (!Number.isSafeInteger(expiresAt)) throw new RangeError('Invalid reservation expiry');
        row.reservations.push({ id, tokens, createdAt: now, expiresAt });
        return row.outcomes === undefined
          ? ({ status: 'reserved', id } as const)
          : ({ status: 'reserved', id, outcomes: row.outcomes ?? {} } as const);
      });
    },
    /** Reconcile the hold with actual usage and any new model statistics. */
    settle(scope: Scope, period: string, id: string, actual: number, delta?: Outcomes) {
      quantity(actual);
      return update(scope, period, async (row, late) => {
        const index = row.reservations.findIndex(r => r.id === id);
        if (index >= 0) row.reservations.splice(index, 1);
        else if (!late || !(await late.take(id))) return undefined;
        row.tokens = quantity(policy().token_sum(quantity(row.tokens), actual));
        if (delta && row.outcomes !== undefined) row.outcomes = mergeOutcomes(row.outcomes ?? {}, delta);
        return { usedTokens: row.tokens };
      });
    },
  } satisfies ReservationOptions<Scope>['store'];
}
