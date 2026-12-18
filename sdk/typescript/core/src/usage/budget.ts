import { settledUSD, usageSummary } from './cost.js';
import { policy } from '../wasm.js';
import { amount, within } from './decimal.js';
import type { TokenBudget } from '../transport/wire.js';
export type { TokenBudget, TokenReport } from '../transport/wire.js';
import { checkLimitPlacement } from './invocation.js';
import type { NoBudgetLimits, ReservationLimits } from './invocation.js';
import { agentError } from '../transport/errors.js';
import { defaultMaxOutputTokens } from './limits.js';
import { mergeOutcomes, turnOutcomes, type Outcomes } from '../routing/outcomes.js';
import type { TurnUsage, TraceEntry } from './accounting.js';

/** One scoped account row: settled charges plus pending reservations. */
export interface MonthlyAccount {
  /** Per-model usage and reviewer decisions. */
  outcomes?: Outcomes;
  /** Settled token spend. */
  tokens: number;
  /** Settled dollar spend. */
  usd: string;
  /** Settled turns whose cost could not be priced. */
  unpriced: number;
  incompleteTokens?: boolean;
  /** Open reservations by hold id. */
  holds: Record<string, { tokens: number; usd: number; createdAt: number; expiresAt: number }>;
}

// Implement this operation as a transaction over one account key.
// Returning without committing the callback's changes is a storage error.
export interface BudgetStore {
  update<T>(key: string, change: (account: MonthlyAccount) => T): Promise<T>;
}

export function checkBudgetStore(store: BudgetStore | undefined, field: string) {
  if (store !== undefined && typeof store?.update !== 'function') throw new TypeError('Expected ' + field + '.update');
}
export function memoryBudgetStore(): BudgetStore {
  const accounts = new Map<string, MonthlyAccount>();
  return {
    async update(key, change) {
      const account = structuredClone(accounts.get(key) ?? { tokens: 0, usd: '0', unpriced: 0, holds: {} });
      const result = change(account);
      accounts.set(key, account);
      return result;
    },
  };
}

export function budgetExceeded() {
  return agentError('budget_exceeded');
}

/** What every completed turn reports back to the app. */
export interface TurnAccounting<U = TurnUsage> {
  /** Ordered trace of routing decisions, tool dispatches and metered calls. */
  trace: readonly TraceEntry[];
  /** Whole-turn usage including classification, review and rejected attempts. */
  usage: U;
  /** The balance after settlement, when a budget is configured. */
  budget?: TokenBudget;
}

export interface TurnBudget extends Omit<ReservedBudget, 'maxOutputTokens'> {
  maxTurnTokens: number;
}

export interface ReservedBudget<Reply = Response> extends ReservationLimits {
  /** Output cap used to size the reservation. */
  maxOutputTokens: number;
  /** Stop threshold checked between calls. An in-flight call can exceed it. */
  maxTurnTokens?: number;
  /** Atomically reserve tokens; resolve `reply` to reject before inference. */
  reserve(tokens: number): Promise<{ reply: Reply } | TokenGrant>;
}

/** An accepted reservation; `settle` commits the turn's actual usage. */
export interface TokenGrant {
  grantedTokens?: number;
  /** Commit actual usage and recover the unused reservation. */
  settle(usage: TurnUsage): Promise<void | TokenBudget>;
}

function balance(limitTokens: number, usedTokens: number, incomplete = false): TokenBudget {
  if (!Number.isSafeInteger(usedTokens) || usedTokens < 0) throw new RangeError('Invalid usedTokens');
  const remainingTokens = policy().token_grant(limitTokens, usedTokens, limitTokens, true, incomplete);
  return { limitTokens, usedTokens, remainingTokens };
}

interface HoldOptions {
  /** Time before an unconfirmed reservation releases capacity, in milliseconds. Default 15 minutes. */
  holdTtlMs?: number;
  /** Clock used for reservation timestamps and UTC billing periods. */
  now?: () => Date;
}
interface AllowanceOptions extends HoldOptions, NoBudgetLimits {
  /** Cumulative spend before this turn. Never added to the stored total. */
  usedTokens?: number;
  /** Maximum token reservation per turn. An in-flight call can exceed it. @default 12000 */
  maxTurnTokens?: number;
  /** Authenticated allowance key; change it to start a new balance. */
  scope?: string;
  /** Shared transactional store; defaults to in-memory per assistant. */
  store?: BudgetStore;
}

export interface MonthlyTokens extends AllowanceOptions {
  /** UTC calendar-month limit with automatic rollover. */
  monthlyTokens: number;
  limitTokens?: never;
}

/** `{ limitTokens }` for a fixed balance, `{ monthlyTokens }` for UTC monthly rollover. */
export type TokenAllowance = (AllowanceOptions & { limitTokens: number; monthlyTokens?: never }) | MonthlyTokens;

export function tokenAllowance(options: TokenAllowance) {
  const { usedTokens, scope, store, maxTurnTokens = 12000 } = options;
  if (options.limitTokens !== undefined && options.monthlyTokens !== undefined)
    throw new TypeError('Choose either limitTokens or monthlyTokens');
  const monthly = options.limitTokens === undefined;
  const limitTokens = monthly ? options.monthlyTokens : options.limitTokens;
  if (!Number.isSafeInteger(limitTokens) || limitTokens < 0) throw new RangeError('Invalid limitTokens');
  return createBudget(
    { limitTokens, usedTokens, scope, store, maxTurnTokens, now: options.now, holdTtlMs: options.holdTtlMs },
    monthly ? () => utcMonth(options.now) : undefined,
    true,
  );
}

function utcMonth(now?: () => Date) {
  return (now?.() ?? new Date()).toISOString().slice(0, 7);
}

interface MonthlyOptions extends HoldOptions, ReservationLimits {
  usedTokens?: number;
  monthlyTokens?: number;
  monthlyUSD?: number;
  maxTurnTokens: number;
  reserveUSD?: number;
  maxOutputTokens?: number;
  scope?: string;
  store?: BudgetStore;
}
/** A `TurnBudget` reserving against a UTC-monthly account; pair with a shared `BudgetStore` across workers. */
export function monthlyBudget(options: MonthlyOptions) {
  checkLimitPlacement(options, 'reservation');
  const { monthlyTokens, ...rest } = options;
  return createBudget({ ...rest, limitTokens: monthlyTokens }, () => utcMonth(options.now), false);
}

function createBudget(
  options: Omit<MonthlyOptions, 'monthlyTokens'> & { limitTokens?: number },
  period: (() => string) | undefined,
  partial: boolean,
) {
  const {
    limitTokens,
    monthlyUSD,
    usedTokens = 0,
    maxTurnTokens,
    reserveUSD = 0,
    maxOutputTokens = defaultMaxOutputTokens,
    holdTtlMs = 15 * 60_000,
    scope = 'default',
    store = memoryBudgetStore(),
  } = options;
  checkBudgetStore(store, 'budget.store');
  if (
    !scope.trim() ||
    !Number.isSafeInteger(holdTtlMs) ||
    holdTtlMs < 1 ||
    !Number.isSafeInteger(maxTurnTokens) ||
    maxTurnTokens < 1 ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    (limitTokens === undefined && monthlyUSD === undefined) ||
    (limitTokens !== undefined && (!Number.isSafeInteger(limitTokens) || limitTokens < 0)) ||
    (monthlyUSD !== undefined && (!Number.isFinite(monthlyUSD) || monthlyUSD < 0 || reserveUSD <= 0)) ||
    !Number.isFinite(reserveUSD) ||
    reserveUSD < 0
  )
    throw new RangeError('Invalid budget or per-turn limits');
  if (
    !Number.isSafeInteger(usedTokens) ||
    usedTokens < 0 ||
    (options.usedTokens !== undefined && limitTokens === undefined)
  )
    throw new RangeError('Invalid usedTokens');
  const accountKey = () => JSON.stringify(period ? [scope, period()] : [scope]);
  const initialKey = usedTokens ? accountKey() : undefined;
  function account<T>(key: string, change: (row: MonthlyAccount, now: number) => T) {
    return store.update(key, row => {
      if (typeof row.usd !== 'string') throw new TypeError('Expected decimal USD balance');
      row.usd = amount([[row.usd, 1]]);
      if (key === initialKey) row.tokens = Math.max(row.tokens, usedTokens);
      const now = options.now ? options.now().getTime() : Date.now();
      if (!Number.isSafeInteger(now + holdTtlMs)) throw new RangeError('Invalid reservation expiry');
      for (const [id, hold] of Object.entries(row.holds)) {
        if (hold.expiresAt <= now) delete row.holds[id];
      }
      return change(row, now);
    });
  }
  return {
    maxTurnTokens,
    maxOutputTokens,
    snapshot: () => account(accountKey(), row => structuredClone(row)),
    async reserve(requested: number) {
      if (!Number.isSafeInteger(requested) || requested < 1) throw new RangeError('Invalid reservation');
      const key = accountKey();
      const id = crypto.randomUUID();
      const grant = await account(key, (row, createdAt) => {
        const holds = Object.values(row.holds);
        const pending = holds.reduce((sum, hold) => sum + hold.tokens, row.tokens);
        const tokens = policy().token_grant(
          limitTokens ?? Number.MAX_SAFE_INTEGER,
          limitTokens === undefined ? 0 : pending,
          Math.min(requested, maxTurnTokens),
          partial,
          limitTokens !== undefined && !!row.incompleteTokens,
        );
        if (!tokens) return 0;
        if (
          monthlyUSD !== undefined &&
          !within(monthlyUSD, row.unpriced > 0, [row.usd, reserveUSD, ...holds.map(h => h.usd)])
        )
          return 0;
        row.holds[id] = { tokens, usd: reserveUSD, createdAt, expiresAt: createdAt + holdTtlMs };
        return { grantedTokens: tokens };
      });
      if (!grant)
        return {
          reply: budgetExceeded(),
        };
      // Expiry releases capacity only. The original grant may still report billed
      // work after another worker reclaimed its hold, even across a UTC rollover.
      async function commit(usage: TurnUsage) {
        return store.update(key, row => {
          if (
            !Number.isSafeInteger(usage.totalTokens) ||
            usage.totalTokens < 0 ||
            (usage.cost !== null && (!Number.isFinite(usage.cost) || usage.cost < 0))
          )
            throw new RangeError('Invalid usage');
          if (typeof row.usd !== 'string') throw new TypeError('Expected decimal USD balance');
          const delta = turnOutcomes(usage);
          if (Object.keys(delta).length) row.outcomes = mergeOutcomes(row.outcomes ?? {}, delta);
          const { knownTokens, totalTokens, cost } = usageSummary(usage);
          const settledTokens = policy().token_sum(row.tokens, knownTokens);
          if (Number.isNaN(settledTokens)) throw new RangeError('Invalid token balance');
          row.tokens = settledTokens;
          if (totalTokens === null) row.incompleteTokens = true;
          const updated = amount([
            [row.usd, 1],
            [settledUSD(usage), 1],
          ]);
          if (!Number.isFinite(Number(updated))) throw new RangeError('Invalid cost');
          if (cost === null) row.unpriced++;
          row.usd = updated;
          delete row.holds[id];
          if (limitTokens !== undefined) return balance(limitTokens, row.tokens, row.incompleteTokens);
        });
      }
      let pending: ReturnType<typeof commit> | undefined;
      return { ...grant, settle: (usage: TurnUsage) => (pending ??= commit(usage)) };
    },
  };
}

// For applications with an existing transactional quota table. Keep admission
// and settlement on the same scoped hold, even across a billing boundary.
export type ReservationOptions<Scope> = ReservationLimits & {
  limitTokens: number;
  /** Authenticated quota key. */
  scope: Scope;
  /** Billing-period key derived from the clock (e.g. UTC month). */
  period: (now: Date) => string;
  /** Transactional quota table. Keep admission and settlement on the same scoped hold. */
  store: {
    /** Atomically hold `tokens`; `busy` means another reservation is pending, `limit` the quota is out. */
    reserve(
      scope: Scope,
      period: string,
      tokens: number,
      limitTokens: number,
    ): Promise<{ status: 'reserved'; id: string; outcomes?: Outcomes } | { status: 'busy' | 'limit' }>;
    /** Commit actual usage under the hold, merging review outcomes. */
    settle(
      scope: Scope,
      period: string,
      id: string,
      tokens: number,
      delta?: Outcomes,
    ): Promise<void | { usedTokens: number }>;
  };
  /** Reply bodies for denied admissions by reason. */
  denied?: Record<'busy' | 'limit', object>;
};

// Managed turns reserve an explicit ceiling. Structured turns can estimate
// the request from the actual prompt, tool catalog and output allowance.
export function reservedTurnTokens<Scope>(
  options: ReservationOptions<Scope> & { maxTurnTokens: number; maxOutputTokens?: never },
) {
  checkLimitPlacement(options, 'budget');
  if (!Number.isSafeInteger(options.maxTurnTokens) || options.maxTurnTokens < 0)
    throw new RangeError('Expected a nonnegative maxTurnTokens');
  return { ...reservation(options), maxTurnTokens: options.maxTurnTokens };
}

/** A `ReservedBudget` over a transactional quota table, sized from `maxOutputTokens`. */
export function reservedResponseTokens<Scope>(
  options: ReservationOptions<Scope> & { maxOutputTokens?: number; maxTurnTokens?: never },
) {
  checkLimitPlacement(options, 'reservation');
  if ('maxTurnTokens' in options) throw new TypeError('Unsupported maxTurnTokens on response reservation');
  const { maxOutputTokens = defaultMaxOutputTokens } = options;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)
    throw new RangeError('Expected a positive maxOutputTokens');
  return { ...reservation(options), maxOutputTokens };
}

function reservation<Scope>(options: ReservationOptions<Scope>) {
  const { scope, store, limitTokens } = options;
  if (!Number.isSafeInteger(limitTokens) || limitTokens < 0) throw new RangeError('Invalid token allowance');
  return {
    async reserve(tokens: number) {
      const period = options.period(new Date());
      const hold = await store.reserve(scope, period, tokens, limitTokens);
      if (hold.status !== 'reserved') {
        const custom = options.denied?.[hold.status];
        const reply = custom
          ? Response.json(custom, { status: 429, headers: { 'Cache-Control': 'no-store' } })
          : agentError(hold.status === 'busy' ? 'budget_busy' : 'budget_exceeded');
        return { reply };
      }
      const commit = async (usage: TurnUsage) => {
        // Numeric-only stores cannot record an unknown total. Preserve the reservation.
        const { knownTokens, totalTokens } = usageSummary(usage);
        const billed = policy().settle_tokens(knownTokens, tokens, totalTokens === null);
        const result = hold.outcomes
          ? await store.settle(scope, period, hold.id, billed, turnOutcomes(usage))
          : await store.settle(scope, period, hold.id, billed);
        if (result) return balance(limitTokens, result.usedTokens);
      };
      let pending: ReturnType<typeof commit> | undefined;
      return { settle: (usage: TurnUsage) => (pending ??= commit(usage)) };
    },
  };
}
