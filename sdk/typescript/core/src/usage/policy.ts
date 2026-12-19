import { amount, within } from './decimal.js';
import { budgetExceeded } from './budget.js';
import { settledUSD, usageSummary } from './cost.js';
import type { TurnUsage } from '../types/usage.js';

export interface ApprovalBudget {
  readonly scope: string;
  /** Charge an approved dispatch against the remaining tool allowance. */
  admit(name: string): Promise<boolean>;
}

export function approvalPolicy(budget: unknown): ApprovalBudget | undefined {
  if (!budget || typeof budget !== 'object' || !('reserve' in budget)) return;
  const approval = (budget as { approval?: ApprovalBudget }).approval;
  if (!approval || typeof approval.scope !== 'string' || !approval.scope.trim() || typeof approval.admit !== 'function')
    throw new TypeError('Custom reservations with interrupts require budget.approval');
  return approval;
}

export function toolAdmission(grant: object, budget: unknown) {
  if ('admitTool' in grant && typeof grant.admitTool === 'function') {
    return (name: string) => (grant as { admitTool(name: string): boolean }).admitTool(name);
  }
  if (budget && typeof budget === 'object' && 'approval' in budget)
    throw new TypeError('Expected dispatch admission on the reservation');
}

/** A daily, monthly or lifetime ceiling on tokens, cost or tool dispatches, with a reservation per run. */
type BudgetLimit = {
  readonly period: 'day' | 'month' | 'lifetime';
  /** USD for cost, otherwise a whole count. */
  readonly limit: number;
  /** Expected maximum for one invocation. */
  readonly reserve: number;
} & (
  | { readonly metric: 'tokens' | 'cost'; readonly tool?: never }
  | { readonly metric: 'tool.dispatch'; readonly tool?: string }
);

/** Serialize transactions per account and commit the returned snapshot atomically. */
export interface BudgetPolicyStore {
  /** Atomically update the budget snapshot for this scope. */
  update<T>(scope: string, change: (snapshot?: string) => { snapshot: string; result: T }): Promise<T>;
}
interface Bucket {
  used: string;
  unknown: boolean;
  holds: Record<string, { expires: number; value: number }>;
}
type Accounts = Record<string, Bucket>;

function memory(): BudgetPolicyStore {
  const accounts = new Map<string, string>();
  return {
    async update(scope, change) {
      const { snapshot, result } = change(accounts.get(scope));
      accounts.set(scope, snapshot);
      return result;
    },
  };
}

function validate(limit: BudgetLimit): BudgetLimit {
  const { metric, period, tool, reserve, limit: cap } = limit;
  if (
    !['day', 'month', 'lifetime'].includes(period) ||
    !['tokens', 'cost', 'tool.dispatch'].includes(metric) ||
    !Number.isFinite(cap) ||
    cap < 0 ||
    !Number.isFinite(reserve) ||
    reserve <= 0 ||
    (metric !== 'cost' && (!Number.isSafeInteger(reserve) || !Number.isSafeInteger(cap))) ||
    (tool !== undefined && (metric !== 'tool.dispatch' || typeof tool !== 'string' || !tool.trim()))
  )
    throw new TypeError('Invalid budget limit');
  // Snapshot exactly the values checked above, including inherited accessors.
  return metric === 'tool.dispatch'
    ? { metric, period, tool, reserve, limit: cap }
    : { metric, period, reserve, limit: cap };
}

function chargesFor(rules: readonly BudgetLimit[], usage: TurnUsage) {
  const summary = usageSummary(usage);
  return rules.map(rule => {
    switch (rule.metric) {
      case 'tokens':
        return { value: summary.knownTokens, unknown: summary.totalTokens === null };
      case 'cost':
        return { value: settledUSD(usage), unknown: summary.cost === null };
      case 'tool.dispatch':
        if (!usage.entries) throw new TypeError('Missing tool usage');
        return {
          value: usage.entries.filter(e => e.metric === 'tool.dispatch' && (!rule.tool || e.source === rule.tool))
            .length,
          unknown: false,
        };
    }
  });
}

/** Reserve and settle multiple spending limits together. Supply a shared store to coordinate workers. */
export function createBudget(options: {
  limits: readonly BudgetLimit[];
  scope?: string;
  store?: BudgetPolicyStore;
  holdTtlMs?: number;
  now?: () => Date;
}) {
  const { limits, scope = 'default', store = memory(), holdTtlMs = 900000, now = () => new Date() } = options;
  if (
    !scope.trim() ||
    !Number.isSafeInteger(holdTtlMs) ||
    holdTtlMs < 1 ||
    typeof store.update !== 'function' ||
    !Array.isArray(limits) ||
    !limits.length
  )
    throw new TypeError('Invalid budget configuration');
  const rules = Array.from(limits, validate);
  const keys = rules.map(r => JSON.stringify([r.metric, r.period, r.tool]));
  if (new Set(keys).size !== keys.length) throw new TypeError('Duplicate budget limit');
  const tokenCaps = rules.filter(r => r.metric === 'tokens').map(r => r.reserve);
  const maxTurnTokens = tokenCaps.length ? Math.min(...tokenCaps) : 12000;
  function transact<T>(work: (accounts: Accounts) => T) {
    return store.update(scope, snapshot => {
      const data = snapshot === undefined ? { version: 1, accounts: {} } : JSON.parse(snapshot);
      if (data?.version !== 1 || !data.accounts || Array.isArray(data.accounts) || typeof data.accounts !== 'object')
        throw new TypeError('Invalid budget snapshot');
      const result = work(data.accounts);
      return { snapshot: JSON.stringify(data), result };
    });
  }
  function inspect(accounts: Accounts, index: number, time: number, value: number) {
    const rule = rules[index];
    const iso = new Date(time).toISOString();
    const period = rule.period === 'lifetime' ? '' : iso.slice(0, rule.period === 'day' ? 10 : 7);
    const key = keys[index] + period;
    const row = (accounts[key] ??= { used: '0', unknown: false, holds: {} });
    for (const [id, hold] of Object.entries(row.holds)) if (hold.expires <= time) delete row.holds[id];
    const denied = !within(rule.limit, row.unknown, [row.used, value, ...Object.values(row.holds).map(h => h.value)]);
    return { key, value, denied };
  }
  const budget = {
    maxTurnTokens,
    /** Reserve capacity under all applicable limits before starting a turn. */
    async reserve(requested: number) {
      if (!Number.isSafeInteger(requested) || requested <= 0) throw new RangeError('Invalid reservation');
      const tokens = Math.min(maxTurnTokens, requested);
      const id = crypto.randomUUID();
      const selected = await transact(accounts => {
        const time = now().getTime();
        const expires = time + holdTtlMs;
        if (!Number.isSafeInteger(expires)) throw new RangeError('Invalid reservation time');
        const portions = rules.map((rule, i) =>
          inspect(accounts, i, time, rule.metric === 'tokens' ? tokens : rule.reserve),
        );
        if (portions.some(p => p.denied)) return;
        for (const { key, value } of portions) accounts[key].holds[id] = { expires, value };
        return portions.map(p => p.key);
      });
      if (!selected) return { reply: budgetExceeded() };
      let pending: Promise<void> | undefined;
      const commit = async (usage: TurnUsage | null) => {
        if (
          usage !== null &&
          (!usage ||
            !Number.isSafeInteger(usage.totalTokens) ||
            usage.totalTokens < 0 ||
            !Array.isArray(usage.calls) ||
            (usage.cost !== null && (!Number.isFinite(usage.cost) || usage.cost < 0)))
        )
          throw new TypeError('Invalid settlement');
        const charges = usage && chargesFor(rules, usage);
        return transact(accounts => {
          selected.forEach((key, i) => {
            const row = accounts[key];
            delete row.holds[id];
            const cost = charges?.[i];
            if (cost) {
              row.used = amount([
                [row.used, 1],
                [cost.value, 1],
              ]);
              row.unknown ||= cost.unknown;
            }
          });
        });
      };
      const grant = {
        grantedTokens: tokens,
        /** Settle reserved capacity against recorded usage once. */
        settle: (usage: TurnUsage) =>
          (pending ??= usage == null ? Promise.reject(new TypeError('Invalid settlement')) : commit(usage)),
        /** Return an unused reservation without charging it. */
        release: () => (pending ??= commit(null)),
      };
      const counters = rules
        .filter(rule => rule.metric === 'tool.dispatch')
        .map(rule => ({ tool: rule.tool, remaining: rule.reserve }));
      function admitTool(name: string) {
        const matches = counters.filter(c => !c.tool || c.tool === name);
        if (matches.some(c => !c.remaining)) return false;
        for (const counter of matches) counter.remaining--;
        return true;
      }
      return {
        ...grant,
        /** Consume one dispatch from each matching tool allowance if all permit it. */
        admitTool,
      };
    },
  };
  // A resumed approval dispatches one action without a model call. Charge
  // the attempt atomically, including a failed or indeterminate write.
  const approval: ApprovalBudget = {
    scope,
    admit: name =>
      transact(accounts => {
        const time = now().getTime();
        const rows: Bucket[] = [];
        for (const [i, rule] of rules.entries()) {
          if (rule.metric !== 'tool.dispatch' || (rule.tool && rule.tool !== name)) continue;
          const { key, denied } = inspect(accounts, i, time, 1);
          if (denied) return false;
          rows.push(accounts[key]);
        }
        for (const row of rows)
          row.used = amount([
            [row.used, 1],
            [1, 1],
          ]);
        return true;
      }),
  };
  return { ...budget, approval };
}
