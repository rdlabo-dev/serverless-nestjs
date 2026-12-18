import { test } from 'node:test';
import assert from 'node:assert/strict';
import { direct } from './direct.mjs';
import { replay } from '../../eval/replay.mjs';

function account() {
  return {
    policy: { tokenLimit: 200, costLimit: 1, reserveTokens: 150, reserveCost: 0.5 },
    update(change) {
      const next = change(this.snapshot ?? null);
      this.snapshot = next.account;
      return next;
    },
  };
}

function run(budget, overrides = {}) {
  const provider = replay({ next: () => ({ text: 'done' }) }, true);
  return direct({
    budget,
    provider,
    question: 'ready?',
    tools: {},
    limits: { maxSteps: 2 },
    signal: new AbortController().signal,
    ...overrides,
  });
}

test('an unknown price settles reported tokens and blocks another reservation', async () => {
  const budget = account();
  assert.equal((await run(budget)).errorCode, 'budget_exceeded');
  assert.equal(budget.snapshot.tokens, 67);
  assert.equal(budget.snapshot.unpriced, true);
  budget.policy.tokenLimit = 1000;
  const denied = await run(budget);
  assert.equal(denied.errorCode, 'budget_exceeded');
  assert.deepEqual(denied.usage, { inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: 0 });
  assert.deepEqual(budget.snapshot.holds, {});
});

test('a cancellation before inference releases capacity, an interrupted provider leaves unknown usage', async () => {
  const budget = account();
  await assert.rejects(run(budget, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(budget.snapshot.unpriced, false);
  const provider = Object.assign(
    () => ({
      transport() {
        throw Error('lost');
      },
    }),
    { models: { routine: 'x' } },
  );
  await assert.rejects(run(budget, { provider }), /lost/);
  assert.equal(budget.snapshot.unpriced, true);
  assert.equal(budget.snapshot.unknownTokens, true);
  assert.deepEqual(budget.snapshot.holds, {});
});

test('Workers prices generation at the Rust selected tier and review independently', async () => {
  const budget = account(),
    selected = [];
  const provider = Object.assign(
    () => ({
      transport({ model }) {
        selected.push(model);
        return {
          status: 'calls',
          tokens: 5,
          inputTokens: 3,
          outputTokens: 2,
          calls: [{ name: 'answer_question', args: { message: 'done' } }],
        };
      },
      jev() {
        return {
          answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } },
          tokens: 4,
          cost: 0.2,
        };
      },
    }),
    { models: { routine: 'cheap', reasoning: 'strong' } },
  );
  const routing = { needsReasoning: true, rates: { reasoning: { input: 1, output: 2 } } };
  assert.equal((await run(budget, { provider, routing })).text, 'done');
  assert.deepEqual(selected, ['strong']);
  assert.equal(budget.snapshot.usd, '0.200007');
  assert.equal(budget.snapshot.tokens, 9);
});

test('a pending hold blocks concurrent work and bills a cancelled but reported response', async () => {
  const budget = account();
  const controller = new AbortController();
  const provider = Object.assign(
    () => ({
      async transport() {
        assert.equal((await run(budget)).errorCode, 'budget_exceeded');
        controller.abort();
        return { status: 'calls', tokens: 4, cost: 0.04, calls: [] };
      },
    }),
    { models: { routine: 'x' } },
  );
  await assert.rejects(run(budget, { provider, signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(budget.snapshot, {
    tokens: 4,
    usd: '0.04',
    holds: {},
    unknownTokens: false,
    unpriced: false,
  });
});

test('invalid provider counts cannot silently release reserved funds', async () => {
  const budget = account();
  const provider = Object.assign(
    () => ({
      transport() {
        return { status: 'calls', tokens: -1, cost: 0.01, calls: [] };
      },
    }),
    { models: { routine: 'x' } },
  );
  await assert.rejects(run(budget, { provider }));
  assert.equal(budget.snapshot.unknownTokens, true);
});

test('a classifier callback runs only after admission and is priced even on failure', async () => {
  const budget = account();
  let calls = 0;
  const routing = () => {
    calls++;
    return { value: { classification: null }, tokens: 1, cost: 0.5 };
  };
  assert.equal((await run(budget, { routing })).errorCode, 'budget_exceeded');
  assert.equal(budget.snapshot.usd, '0.5');
  assert.equal((await run(budget, { routing })).errorCode, 'budget_exceeded');
  assert.equal((await run(budget, { routing })).errorCode, 'budget_exceeded');
  assert.equal(calls, 2);
});

test('abort after generation retains the tier for pending charges', async () => {
  const budget = account(),
    controller = new AbortController();
  const provider = Object.assign(
    () => ({
      transport() {
        controller.abort();
        return { status: 'calls', tokens: 5, inputTokens: 3, outputTokens: 2, calls: [] };
      },
    }),
    { models: { routine: 'cheap' } },
  );
  const routing = { rates: { routine: { input: 1, output: 2 }, review: { input: 10, output: 20 } } };
  await assert.rejects(run(budget, { provider, routing, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(budget.snapshot.usd, '0.000007');
});

test('charge a malformed classifier receipt but reject invalid limits before routing', async () => {
  const budget = account();
  let calls = 0;
  const routing = () => {
    calls++;
    return { value: { classification: null }, tokens: -1, cost: 0.03 };
  };
  await assert.rejects(run(budget, { routing, limits: { maxSteps: 2, maxTokens: -1 } }));
  assert.equal(calls, 0);
  await assert.rejects(run(budget, { routing }));
  assert.equal(budget.snapshot.unknownTokens, true);
  assert.equal(budget.snapshot.usd, '0.03');
});

test('classification attempts survive failure before Rust receives grant metadata', async () => {
  for (const malformed of [true, false]) {
    const budget = account();
    let attempts;
    const update = budget.update.bind(budget);
    budget.update = change => {
      const result = update(change);
      attempts = result.attempts;
      return result;
    };
    const routing = () => {
      if (!malformed) throw Error('classifier disconnected');
      return { value: { classification: null }, tokens: -1, cost: 0.03 };
    };
    await assert.rejects(run(budget, { routing }));
    assert.deepEqual(attempts, [{ stage: 'classify', tokens: null, usd: malformed ? '0.03' : null }]);
    assert.equal(budget.snapshot.unknownTokens, true);
  }
});

test('a zero token limit never starts classification', async () => {
  const budget = account();
  let calls = 0;
  const routing = () => {
    calls++;
    return { value: null, tokens: 1, cost: 0.03 };
  };
  assert.equal((await run(budget, { routing, limits: { maxSteps: 2, maxTokens: 0 } })).errorCode, 'budget_exceeded');
  assert.equal(calls, 0);
  assert.equal(budget.snapshot.tokens, 0);
});
