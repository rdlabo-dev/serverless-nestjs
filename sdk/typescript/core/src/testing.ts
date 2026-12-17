import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import { createAgent } from './agent/create.js';
import type { ThreadStore } from './conversation/thread-store.js';
import { defineProvider } from './provider.js';
import { tool } from './tools/registry.js';
import { monthlyBudget, type BudgetStore } from './usage/budget.js';

export interface StoreTestOptions {
  /** Require `withLock` to be implemented (recommended for multi-worker stores). */
  readonly requireLock?: boolean;
}

export type ThreadStoreFactory = () => ThreadStore | Promise<ThreadStore>;
export type BudgetStoreFactory = () => BudgetStore | Promise<BudgetStore>;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Store conformance failed: ' + message);
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type TargetInput = { target: string };

const targetSchema: StandardSchemaV1<TargetInput> & StandardJSONSchemaV1<TargetInput> = {
  '~standard': {
    version: 1,
    vendor: 'agent-inside-conformance',
    validate(value: unknown) {
      if (typeof value === 'object' && value !== null && 'target' in value && typeof (value as { target: unknown }).target === 'string') {
        return { value: { target: (value as { target: string }).target } };
      }
      return { issues: [{ message: 'Expected { target: string }' }] };
    },
    jsonSchema: {
      input() {
        return {
          type: 'object',
          properties: { target: { type: 'string' } },
          required: ['target'],
          additionalProperties: false,
        };
      },
      output() {
        return { type: 'object' };
      },
    },
  },
};

function hasLock(store: ThreadStore): store is Required<ThreadStore> {
  return typeof store.withLock === 'function';
}

/**
 * Verify that a custom `ThreadStore` satisfies Agent Inside's persistence,
 * key-isolation, locking, and approval/idempotency contracts.
 */
export async function testThreadStore(
  storeOrFactory: ThreadStore | ThreadStoreFactory,
  options: StoreTestOptions = {},
): Promise<void> {
  const store = typeof storeOrFactory === 'function' ? await storeOrFactory() : storeOrFactory;
  check(store && typeof store.load === 'function' && typeof store.save === 'function', 'ThreadStore must implement load() and save()');

  const suffix = Math.random().toString(36).slice(2, 10);
  const missingKey = `["conformance","missing-${suffix}"]`;
  check((await store.load(missingKey)) === undefined, 'load() must return undefined for a missing key');

  // 1. Opaque key & snapshot round-trip (JSON-encoded scoped key, unicode, >16 KiB).
  const keyA = `["tenant:a/1","user:α","550e8400-e29b-41d4-a716-446655440000-${suffix}"]`;
  const keyB = `["tenant:b/2","user:β","550e8400-e29b-41d4-a716-446655440001-${suffix}"]`;
  const largePayload = JSON.stringify({ v: 1, note: '日本語\n"quoted"\\slash', padding: 'x'.repeat(20_000) });
  await store.save(keyA, largePayload);
  check((await store.load(keyA)) === largePayload, 'save() + load() must preserve opaque keys and large UTF-8 snapshots verbatim');

  // 2. Key isolation & overwrite semantics.
  await store.save(keyB, '{"v":1,"slot":"B"}');
  check((await store.load(keyA)) === largePayload, 'saving key B must not alter key A');
  check((await store.load(keyB)) === '{"v":1,"slot":"B"}', 'load() must return the exact snapshot saved for key B');

  const updatedA = '{"v":2,"slot":"A-updated"}';
  await store.save(keyA, updatedA);
  check((await store.load(keyA)) === updatedA, 'saving an existing key must replace the previous snapshot');

  // 3. Exclusive lock contract.
  if (options.requireLock) {
    check(hasLock(store), 'ThreadStore.withLock is required when requireLock is true');
  }
  if (hasLock(store)) {
    const lockKey = `["conformance","lock-${suffix}"]`;
    const lockResult = await store.withLock(lockKey, async () => 'locked-value');
    check(lockResult === 'locked-value', 'withLock() must resolve to the callback return value');

    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    await Promise.all([
      store.withLock(lockKey, async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push('start-1');
        await delay(25);
        order.push('end-1');
        active -= 1;
      }),
      store.withLock(lockKey, async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push('start-2');
        await delay(5);
        order.push('end-2');
        active -= 1;
      }),
    ]);
    check(maxActive === 1, 'withLock() must serialize concurrent callers on the same key without overlap');
    check(
      (order[0] === 'start-1' && order[1] === 'end-1') || (order[0] === 'start-2' && order[1] === 'end-2'),
      'withLock() must finish the first critical section before starting the second',
    );

    const sentinel = new Error('conformance-lock-error');
    let attempts = 0;
    let caught: unknown;
    try {
      await store.withLock(lockKey, async () => {
        attempts += 1;
        throw sentinel;
      });
    } catch (error) {
      caught = error;
    }
    check(caught === sentinel, 'withLock() must propagate errors thrown by the callback');
    check(attempts === 1, 'withLock() must never replay a failing callback');

    const afterError = await store.withLock(lockKey, async () => 'recovered');
    check(afterError === 'recovered', 'withLock() must release the lock after a callback error');

    // 4. End-to-end Agent Inside approval & idempotency round-trip.
    const state: { executions: number; idempotencyKey: string | undefined } = {
      executions: 0,
      idempotencyKey: undefined,
    };
    const model = defineProvider({
      models: 'conformance-model',
      capabilities: { 'conformance-model': { tools: true, maxOutputTokens: true } },
      async decide({ questions }) {
        const answers = Object.fromEntries(
          Object.entries(questions).map(([key, question]) => [
            key,
            { type: 'choice' as const, choice: Object.keys(question.criteria)[0]!, confidence: 1 },
          ]),
        );
        return { answers, tokens: 1, inputTokens: 1, outputTokens: 0 };
      },
      async generate() {
        return {
          status: 'calls' as const,
          calls: [{ name: 'updateTarget', args: { target: 'table-3' }, id: 'call-1' }],
          tokens: 2,
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    });

    const tools = {
      updateTarget: tool({
        kind: 'action',
        description: 'Update target for store conformance check',
        inputSchema: targetSchema,
        approval: 'required',
        preview: ({ target }) => ({
          revision: 'rev-1',
          summary: `Update ${target}`,
          changes: { target: { before: 'table-2', after: target } },
        }),
        execute: ({ target }, { expectedVersion, idempotencyKey }) => {
          state.executions += 1;
          state.idempotencyKey = idempotencyKey;
          check(expectedVersion === 'rev-1', 'expectedVersion must match approved preview revision');
          return { updated: target };
        },
        reply: (result) => `Updated ${(result as { updated: string }).updated}`,
      }),
    };

    const scope: readonly [string] = [`conformance-${suffix}`];
    const agent = createAgent({
      model,
      tools,
      storage: { conversations: store },
      execution: { interrupts: true, version: 'conformance-v1' },
    });

    const getExecutions = () => state.executions;
    const first = await agent.run('Change to table-3', { scope });
    check(first.finishReason === 'interrupted', `expected interrupted turn, got ${first.finishReason}`);
    check(typeof first.threadId === 'string' && first.threadId.length > 0, 'interrupted turn must persist a threadId');
    check(getExecutions() === 0, 'action must not execute before human approval');

    const resumed = agent.resumeThread(first.threadId, { scope });
    const approved = await resumed.resume({ interruptId: first.interrupt.interruptId, approved: true });
    check(approved.finishReason === 'completed', `expected completed resume, got ${approved.finishReason}`);
    check(approved.text === 'Updated table-3', `unexpected resume reply: ${approved.text}`);
    check(getExecutions() === 1, 'approved action must execute exactly once');
    check(typeof state.idempotencyKey === 'string' && state.idempotencyKey.length > 0, 'approved action must receive an idempotencyKey');

    const duplicate = await resumed.resume({ interruptId: first.interrupt.interruptId, approved: true });
    check(duplicate.finishReason === 'completed', 'duplicate approval must resolve cleanly');
    check(getExecutions() === 1, 'duplicate approval must never execute the action a second time');
  }
}

/**
 * Verify that a custom `BudgetStore` satisfies Agent Inside's transactional
 * update, key-isolation, concurrency, and monthly-budget settlement contracts.
 */
export async function testBudgetStore(storeOrFactory: BudgetStore | BudgetStoreFactory): Promise<void> {
  const store = typeof storeOrFactory === 'function' ? await storeOrFactory() : storeOrFactory;
  check(store && typeof store.update === 'function', 'BudgetStore must implement update()');

  const suffix = Math.random().toString(36).slice(2, 10);
  const keyA = `conformance-budget-a-${suffix}`;
  const keyB = `conformance-budget-b-${suffix}`;

  const returned = await store.update(keyA, (account) => {
    check(account.tokens === 0 && account.unpriced === 0, 'new budget account must start at zero');
    account.tokens = 42;
    account.usd = '0.125';
    account.unpriced = 1;
    account.holds['hold-1'] = { tokens: 10, usd: 0.01, createdAt: 1000, expiresAt: 2000 };
    return 'saved';
  });
  check(returned === 'saved', 'update() must resolve to the callback return value');

  await store.update(keyA, (account) => {
    check(account.tokens === 42, 'update() must persist tokens');
    check(account.usd === '0.125', 'update() must persist decimal usd strings');
    check(account.unpriced === 1, 'update() must persist unpriced count');
    check(account.holds['hold-1']?.tokens === 10, 'update() must persist active holds');
  });

  await store.update(keyB, (account) => {
    check(account.tokens === 0, 'separate budget keys must remain isolated');
  });

  // Concurrent increments must not lose updates.
  const concurrentKey = `conformance-budget-concurrent-${suffix}`;
  await Promise.all(
    Array.from({ length: 10 }, () =>
      store.update(concurrentKey, (account) => {
        account.tokens += 1;
        return account.tokens;
      }),
    ),
  );
  await store.update(concurrentKey, (account) => {
    check(account.tokens === 10, `concurrent updates lost increments: expected 10, got ${account.tokens}`);
  });

  // End-to-end monthlyBudget reservation and settlement.
  const budget = monthlyBudget({
    monthlyTokens: 100,
    maxTurnTokens: 50,
    scope: `conformance-monthly-${suffix}`,
    store,
  });
  const grant = await budget.reserve(30);
  check('settle' in grant, 'monthlyBudget reserve() must grant capacity within limit');
  const balance = await grant.settle({
    totalTokens: 25,
    cost: 0,
    calls: [{ stage: 'generate', model: 'conformance-model', tokens: 25, inputTokens: 15, outputTokens: 10 }],
  });
  check(balance !== undefined && balance.usedTokens === 25 && balance.remainingTokens === 75, 'monthlyBudget settle() must persist exact token usage');
}
