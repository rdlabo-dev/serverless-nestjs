# Usage and cost

How many tokens did one answer use? A single availability check can require
several model calls. Set an allowance for the whole turn and account for
review as well as generation. To measure the overhead for the same task,
[compare model calls and latency with AI SDK](../../eval/README.md#compare-with-ai-sdk).

Pass a budget on each run, for example
`budget: { limitTokens: 500_000, usedTokens: 120_000 }`. A turn reserves up to
12,000 tokens or the remaining balance, whichever is smaller.
Set `maxTurnTokens` inside the budget to change this ceiling. Each new call
checks the grant. A call already underway may exceed it. All reported tokens
are charged. A depleted allowance returns HTTP 429 before inference.
If a structured turn reaches the ceiling before the next step, the default
handler returns 429 or sends an error event for an open stream.

`limitTokens` has no calendar reset. The default counter lives on one
account and covers its threads. Optional `usedTokens` starts it at
the amount already spent.

The default in-memory account store lives as long as the agent. It retains one row per account and billing period, including previous months. Expiring a reservation does not delete the balance. For long-lived services, use a transactional store with a retention policy that accounts for late settlements. See the [server example](http.md#share-one-agent) and supply `budget.store` on each run.

## Per-user allowances

Resolve the plan from the same private application context used by the tools.
The callback runs after authorization on each turn, including recovery.
When the app already loaded the member, read their allowance directly.
For a separate database, the resolver can be asynchronous.

```ts
import { authorizedTools, createAgent } from '@agent-inside/core';

const secured = authorizedTools(auth, tools, async ({ member }) => {
  const plan = await subscriptions.current(member.id);
  return {
    budget: { store: transactionalStore, monthlyTokens: plan?.monthlyTokens ?? 0 },
    limits: { maxSteps: 5 },
  };
});
const agent = createAgent({ model, tools: secured });
const turn = await agent.run(message, { principal, limits: { maxSteps: 3 } });
```

A bound plan rejects a caller-supplied budget. Each limit uses the smaller value.
A failed lookup stops the turn before inference. The authenticated session
selects the account independently of the returned allowance.

Reuse the same transactional store across processes. By default an allowance
follows the billing scope. To pool users, specify a stable `budget.accountId`.
To preserve a former unnamed agent-wide balance, import `sharedAccount` from
`@agent-inside/core` and pass `accountId: sharedAccount` with the original store.
Keep named accounts on their original ID and store. Store keys are opaque.

Only the transactional account settles usage. The optional `modelHistory.record`
callback records model statistics. If that callback fails, the settled turn retains
its answer, trace and usage. Report statistics failures inside your callback.
Use a stable, unique billing key and expose the totals only to authorized
users. Configure `budget.store` with a transactional store across processes.
The greater of stored usage and `usedTokens` wins. Starting a chat does
not reset spending.

For example, after a 300-token turn starting at
120,000, the public fields are

```json
{
  "usage": { "totalTokens": 300 },
  "budget": { "limitTokens": 500000, "usedTokens": 120300, "remainingTokens": 379700 }
}
```

`agent.run()`, `thread.run()` and the completed stream turn return the same
balance alongside detailed usage. The remaining balance is the limit minus
settled usage, floored at zero. Pending reservations affect admission only.

When creating an agent per request, supply a trusted
current `usedTokens` (including zero) on each request or use a shared
transactional `store`. A snapshot alone cannot coordinate concurrent
requests or persist charges after errors. For multiple workers use the
store with an authenticated `scope`. The larger of stored and supplied
usage wins. Change scope to start a new allowance. Keep conversation
memory scoped to the authorized conversation.

For UTC calendar months, `{ monthlyTokens: 500_000 }` retains automatic
rollover. An opening balance applies only to the initial month. The two
options use separate store keys. Use `monthlyBudget` for full-size
reservations or a dollar limit.

```js
import { monthlyBudget } from '@agent-inside/core';
import { modelHistory } from '@agent-inside/core/structured';

const budget = monthlyBudget({ scope: tenantId, monthlyTokens: 500_000, maxTurnTokens: 12_000 });
const history = modelHistory();
const agent = createAgent({ model: Object.assign(model, { modelHistory: history }), tools });
const turn = await agent.run(message, { budget });
```

Reuse these objects across turns within the same scope. The default store
is in memory. For shared quotas, implement atomic `BudgetStore.update`.
Accounting uses UTC months.
The budget store persists settled `usd` as a nonnegative decimal string.
Initialize empty accounts with `usd: "0"`. Admission compares the exact sum
of settled charges and open reservations with the configured limit.
Dollar admission requires both `monthlyUSD` and a positive `reserveUSD`.
Actual charges can exceed the reservation. Unpriced usage blocks further
dollar admissions for that period.

## Abandoned reservations

Built-in allowances and `monthlyBudget` reserve capacity for 15 minutes
by default. Set `holdTtlMs` to a positive integer longer than the longest
expected turn. Each hold records `createdAt` and `expiresAt` in Unix
milliseconds alongside the token and dollar amounts. Use synchronized clocks.
The next reservation or snapshot of the account removes expired holds
atomically. No background job is needed.

Expiry releases capacity. It does not cancel work. A late settlement still
charges actual usage to the original account and period, even if the
capacity has been reused. Repeated calls to the same grant's `settle`
share one promise. Late work can take usage above the limit. Reconcile
provider records if a worker dies before reporting usage or settlement fails.
External reservation adapters manage their own expiry and deduplication.

## Model usage and reviewer decisions

Pass `modelHistory()` as `model.modelHistory` to collect generation tokens, costs and review counts
by difficulty and model. Persist `history.snapshot()` and pass it back to
`modelHistory(snapshot)` to restore it. The reviewer decides whether to accept
a generation. Measure task success independently. These statistics never
change the selected model or override the configured prices.

Use `agent.threads({ conversations })` for shared history. Supply an atomic
`BudgetStore` as `budget.store` alongside `limitTokens`.
A reservation can return `outcomes` (initially `{}`) to `reservedTokens`.
Its store then receives a fifth settlement argument with only this turn’s
statistics. Use `mergeOutcomes` once inside the same transaction as usage.

The router never selects below the required tier. The OpenRouter catalog
is cached for one hour per provider and excludes fixed request fees and
models without tool support. It also reads the cache price when available.

Every returned classifier, generation, compaction and review sample contributes to
`usage.totalTokens`. Here is one illustrative question:

| Stage                | Outcome                                    | Tokens | Running total |
| -------------------- | ------------------------------------------ | -----: | ------------: |
| Classification       | Start on routine                           |     40 |            40 |
| Routine generation   | Two local proposals rejected before review |    120 |           160 |
| Reasoning generation | One lookup proposed                        |    180 |           340 |
| Action review        | Accept and execute once                    |     50 |           390 |
| Reasoning generation | Draft “12 bottles”                         |     90 |           480 |
| Answer review        | Accept                                     |     40 |       **520** |

`usage.calls` lists stage, model, tokens and available cost details.
Each call uses the reported USD cost first, including zero. The AI SDK path reads
gateway and provider metadata and raw usage. Workers AI can also look up a
charge using the log ID on that response. When the amount is unavailable,
the runtime estimates it from the OpenRouter catalog, then falls back to
optional `model.rates` keyed by model ID. To use only your own estimates, disable
catalog pricing. Set `input` and `output` in USD per million tokens. Include Jev's model ID. Set `cachedInput` for discounted cache reads. Only valid cache hits within the reported input count receive this rate.
If any sample lacks both a cost and enough data to compute it, the whole
turn's `usage.cost` is `null`. Known sample costs remain visible.

When rates are available, the router compares models at or above the
difficulty selected by Jev. It moves up if neither unit price increases
and at least one decreases. An optional `successRate` per model (0 to 1,
default 1) divides both prices for this comparison. Supply it from your
own evaluation results. Zero means no observed successes. Missing prices
or a tradeoff between input and output costs preserve the starting choice.
Retries can still escalate. Reported charges never use this adjustment.

```js
const agent = createAgent({ model, tools });
const turn = await agent.run(message, {
  budget: {
    maxTurnTokens: 8000,
    reserve: (tokens) => account.reserve(tokens),
  },
});
```

For a managed conversation, `reserve` returns either `{ reply: Response }`
to decline or `{ settle: async usage => ... }` to admit. A denial skips
inference and history updates. `turn.toResponse()` forwards that host-supplied response, so keep its contents safe for clients. The smaller of the two turn limits applies
if `limits.maxTokens` is also set. The runtime settles observed
usage once even on failure or cancellation. Numeric `budget` values are rejected.

For text agents, tool exceptions and storage failures return a failed
[RunResult](api.md#completion-and-recovery). The result retains observed usage and
the balance if settlement returned one. A failed settlement leaves the balance
unknown. Reconcile with the account before retrying. A transport
that fails before reporting usage may leave some charges unknown. The host
owns quota reservations, persistence and settlement.

For structured turns, the assistant estimates a temporary allowance for
concurrent requests internally. It uses the configured
step limit and accounts for a planned summary. Use the reported `usage` in
`settle` for actual charges. The estimate does not enforce a hard token cap.

For a transactional store, choose the reservation helper that matches the turn type.
The root entry requires `reservedTokens({ store, scope, period, limitTokens, maxTurnTokens })`.
The managed assistant reserves the per-turn ceiling. With `reservedResponseTokens` from `/structured`,
`maxOutputTokens` defaults to 2,400, matching `workersProvider`. The runtime estimates
each turn using the prompt, tools and output limit. Both APIs bind
`store.reserve(scope, period, estimate, limit)` and
`store.settle(scope, period, id, tokens)` to the same reservation.
The store returns a reserved ID or a busy or limit status. Return
`{ usedTokens }` from `settle` with the cumulative total from the same
transaction to include the token report in the response. Returning
`void` keeps the balance private. The host
owns the calendar, transaction safety and expiry of abandoned holds.

### Persist a token reservation

For a transactional token ledger, pass `createReservationStore<Scope>({ update })`
from `@agent-inside/core/structured` as the store. In `update(scope, period, change)`,
lock that account, then await `change(account)`. Initialize new
accounts with `{ tokens: 0, reservations: [] }`. Persist the mutated account and
return the callback result. Roll back all changes together on failure.
Include `outcomes: null` or `outcomes: {}` on new accounts to accumulate
model statistics. Omit the field to store only charges and reservations.

Holds release capacity after 120 seconds (configurable with `holdTtlMs`).
By default they stay in the row until settled, so a late charge can still
be counted once. Unresolved holds can accumulate within a billing period.
To keep that row small, pass `change(account, { save, take })`. The next
reservation moves expired holds to `save(holds)` in the same transaction.
Key receipts by scope, period and hold ID.
`take(id)` must atomically remove a matching receipt and return true only once.
Retain unresolved receipts until settlement or explicit reconciliation. Count
them separately from active holds. A foreground turn can spend the last token.
Pass `'background'` as the fifth reserve argument to require room beyond the estimate.

### Read the provenance of a charge

Inspect each server-side entry in `turn.usage.calls`. A token count and
its dollar price have independent sources.

| Field | reported | estimated | unknown |
| --- | --- | --- | --- |
| `usageStatus` | Provider count | Explicit adapter estimate | Incomplete or absent count |
| `costStatus` | Supplied charge | Rate calculation | No usable price |

An explicit zero is valid. An incomplete token report makes the public
`usage.totalTokens` null, including in HTTP replies and completion events.
The per-call records and internal settlement ledger retain known counts.
Check for null before doing arithmetic or displaying a remaining balance. An adapter with a defensible estimate can
mark its token count as estimated. Supply only actual charges in `cost`. A supplied charge stays reported even when the token count is estimated. The runtime never converts characters
to a guessed token count. Both reported and estimated counts consume limits.
If any charge is unknown, the turn cost is null. The monthly store keeps
known charges and increments `unpriced`. A dollar-limited account then
blocks further reservations until the host reconciles the missing charge.
With a token limit, the runtime stops admitting model calls when the count
is unknown. The built-in token account sets `incompleteTokens` and blocks new
reservations until the host reconciles the account or its period rolls over.
For stores accepting only a numeric settlement, the runtime conservatively
settles at least the original reservation when the total is unknown.
Keep a provider-side quota for a hard billing ceiling.

During a rolling upgrade, keep holds without `createdAt` inline for old workers. Expiry still releases capacity. Drain writers before rolling back to a version that cannot read archived receipts.

### Test a registered read

Use the [tool catalog](tools.md) to exercise the registered read with trusted services.

### Coordinate replies across devices

Use one `createReplySession(onActive)` from `@agent-inside/core/context` per
open transcript. Call `run({ question, id }, { acquire, answer, release })`
on that session with the question ID and a fresh reply ID. The host must
claim the pair atomically and persist the reply against the same pair.
Return false from `answer` only for a known cancellation. Keep ambiguous
writes in the outbox and reconcile them by ID. Call `close()` on scope
change. The host still owns encryption, expiry and cross-device locking.

## Per-attempt usage records

Read `result.usage.entries` on the server. Each immutable record carries a logical
`runId` and a unique `id`. Deduplicate deliveries by record ID. A recovery can
share the run ID and add new work. A repeated receipt adds no work.

- Model records use the stage as the metric, for example `model.generate`.
  The unit is `token`. With `status: 'unknown'`, quantity is a known lower bound
  or null when no count was reported. Check status before summing amounts. The detailed token breakdown stays in `usage.calls`.
- A `tool.dispatch` counts one attempt to invoke the tool handler, including
  requests that pause for approval. Replaying a cached read adds no dispatch.
  A dispatch count alone cannot establish a successful write or billable action.
- A model cost, when available, includes a decimal USD amount and its own
  status. Missing cost means unpriced. An explicit amount of `"0"` means zero.

The reservation settles directly from the ledger. Observer availability and
stream consumption do not affect the charge. Public HTTP responses omit the records.

## Combine limits

When implementing storage, check which update contract your budget uses.

| Option | What the transaction must persist | What update returns |
| --- | --- | --- |
| `budget.store` | The account mutated by `change(account)`. Initialize a missing row with `{ tokens: 0, usd: '0', unpriced: 0, holds: {} }`. | The value returned by `change` |
| `createBudget({ store, limits })` | The opaque `snapshot` returned by `change(previousSnapshot)`. Pass `undefined` for a missing row. | The returned `result` |

Serialize updates per key. Commit before returning the result and keep
the previous state on failure.

Use one budget per trusted account. The following policy reserves both allowances before inference.

```ts
import { createBudget } from '@agent-inside/core';

const budget = createBudget({
  scope: 'team-42',
  limits: [
    { metric: 'tokens', period: 'month', limit: 500000, reserve: 10000 },
    { metric: 'tool.dispatch', tool: 'reserve', period: 'day', limit: 20, reserve: 1 },
  ],
});
```

Pass `budget` on each run or resolve it with the user plan. Every limit needs enough headroom for the reservation, even when a run ultimately uses no tools. A dispatch counts an attempt, including a confirmation request. Approving it later charges one additional dispatch atomically without reserving model usage. Declining costs no dispatch.

Periods use UTC or `lifetime`. Cost limits use USD. Size reservations for the largest expected run. Providers can report more than the estimate after work has started. Unknown consumption blocks subsequent reservations for that metric and period. A hold expires after 15 minutes by default. Late settlement charges the original period. Release manually only when no work started.

The default store lives in one process. For shared quotas, supply a `BudgetPolicyStore` that serializes updates per scope and atomically commits the returned opaque snapshot. Keep the account scope stable across requests. Custom reservations cannot be used with execution checkpoints.

When combining interrupts with a reservation adapter, forward the complete budget and grant. The budget must supply `approval.scope` and an atomic `approval.admit(name)`. Grants must supply `admitTool(name)` to enforce per-run dispatch limits. The built-in policy supplies all three. A pending approval cannot move to another budget scope.
