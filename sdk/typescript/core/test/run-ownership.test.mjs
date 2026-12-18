import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@agent-inside/core';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';
const { createAgent, memoryBudgetStore } = core;
const model = {
  models: { routine: 'a', reasoning: 'b', advanced: 'c' },
  jev: localProvider.jev,
  async transport() {
    return { status: 'calls', tokens: 2, calls: [{ name: 'answer_question', args: { message: 'ok' } }] };
  },
};
test('agent definitions never accept host settings, even inherited accessors', () => {
  for (const key of [
    'auth',
    'budget',
    'storage',
    'limits',
    'execution',
    'onEvent',
    'rates',
    'instructions',
    'modelInputBytes',
    'maxToolOutputBytes',
  ]) {
    for (const options of [{ [key]: undefined }, Object.create({ [key]: undefined })])
      assert.throws(() => createAgent(Object.assign(options, { model, tools: {} })), new RegExp(key));
  }
});
test('the host applies current per-user limits to every entry point', async () => {
  let calls = 0;
  const store = memoryBudgetStore();
  const budgets = { trial: 0, paid: 10000 };
  const settings = user => ({
    context: { user },
    budget: { store, accountId: user, monthlyTokens: budgets[user] },
    limits: { maxSteps: 2 },
  });
  const agent = createAgent({
    model: {
      ...model,
      transport(...args) {
        calls++;
        return model.transport(...args);
      },
    },
  });
  const thread = agent.startThread({ scope: ['trial'] });
  const request = new Request('https://shop.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'stock?' }),
  });
  assert.equal((await thread.run('hello', settings('trial'))).errorCode, 'budget_exceeded');
  assert.equal((await agent.runStreamed('test', settings('trial')).result).errorCode, 'budget_exceeded');
  assert.equal((await agent.handle(request, settings('trial'))).status, 429);
  assert.equal(calls, 0);
  assert.equal((await agent.run('hello', settings('paid'))).finishReason, 'completed');
  budgets.trial = 10000;
  assert.equal((await thread.run('hi', settings('trial'))).finishReason, 'completed');
  assert.equal(calls, 2);
});

test('one named account spans stores and storage handles independently of history', async () => {
  const agent = createAgent({ model });
  const storage = { conversations: core.memoryThreadStore() };
  const budget = { limitTokens: 10000, accountId: 'tenant/alice' };
  const one = await agent.run('hi', { scope: ['alice', 'one'], budget });
  for (const n of [2, 3]) {
    const turn = await agent.threads(storage).run('hi', { scope: ['alice', String(n)], budget });
    assert.equal(turn.budget.usedTokens, n * one.usage.totalTokens);
  }
  await assert.rejects(agent.run('hi', { budget: { ...budget, accountId: Symbol() } }), /accountId/);
  await assert.rejects(agent.run('hi', { principal: 'alice' }), /principal/);
  assert.equal('sharedAccount' in core, false);
  assert.equal('authorizedTools' in core, false);
});

test('attaching history never reconnects the model', () => {
  let count = 0;
  const provider = Object.assign(
    () => {
      count++;
      return model;
    },
    { models: model.models },
  );
  const agent = createAgent({ model: provider });
  agent.threads({ conversations: core.memoryThreadStore() });
  agent.threads({ conversations: core.memoryThreadStore() });
  assert.equal(count, 1);
});

test('a failed context refresh cannot reuse a prior turn or fall back to public access', async () => {
  let calls = 0;
  const agent = createAgent({
    model: {
      ...model,
      transport(...args) {
        calls++;
        return model.transport(...args);
      },
    },
  });
  const thread = agent.startThread({ scope: ['tenant', 'alice', 'membership-1'] });
  const first = await thread.run('hi', { context: async () => ({ user: 'alice' }) });
  assert.equal(first.finishReason, 'completed');
  for (const context of [
    async () => null,
    async () => undefined,
    async () => {
      throw new Error('store unavailable');
    },
  ]) {
    const result = await thread.run('hi', { context }).catch(error => ({ errorCode: error.message }));
    assert.ok(result.errorCode);
  }
  assert.equal(calls, 1);
});

test('unknown settings are rejected without invoking getters', async () => {
  const agent = createAgent({ model });
  const options = Object.create(
    Object.defineProperty({}, 'maxStpes', {
      get() {
        throw new Error('unknown getter read');
      },
    }),
  );
  assert.throws(() => createAgent(Object.assign(Object.create(options), { model })), /maxStpes/);
  assert.throws(() => agent.startThread(options), /maxStpes/);
  await assert.rejects(agent.run('hi', options), /maxStpes/);
  await assert.rejects(agent.startThread().runStreamed('hi', options).result, /maxStpes/);
});
