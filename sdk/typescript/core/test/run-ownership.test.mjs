import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@agent-inside/core';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';
const { createAgent, memoryBudgetStore, authorizedTools } = core;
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
test('one authenticated agent rechecks plan ceilings for every entry point', async () => {
  let calls = 0;
  const store = memoryBudgetStore(),
    budgets = { trial: 0, paid: 10000 };
  const auth = {
    session: user => ({
      scope: ['shop', user],
      authorize: async () => ({ accessVersion: '1', credentialVersion: '1', context: { user } }),
    }),
  };
  const tools = authorizedTools(auth, {}, ({ user }) => ({
    budget: { store, monthlyTokens: budgets[user] },
    limits: { maxSteps: 2 },
  }));
  const agent = createAgent({
    model: {
      ...model,
      transport(...args) {
        calls++;
        return model.transport(...args);
      },
    },
    tools,
  });
  const trial = { principal: 'trial' };
  const thread = agent.startThread(trial);
  const request = () =>
    new Request('https://shop.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'stock?' }),
    });
  assert.equal((await thread.run('hello')).errorCode, 'budget_exceeded');
  assert.equal((await agent.runStreamed('test', trial).result).errorCode, 'budget_exceeded');
  assert.equal((await agent.handle(request(), trial)).status, 429);
  await assert.rejects(agent.run('hello', { ...trial, budget: { limitTokens: 10000 } }));
  await assert.rejects(agent.run('hello', { context: {}, scope: ['shop'] }));
  assert.equal(calls, 0);
  assert.equal((await agent.run('hello', { principal: 'paid' })).finishReason, 'completed');
  budgets.trial = 10000;
  assert.equal((await thread.run('hi')).finishReason, 'completed');
  assert.equal(calls, 2);
});
test('a bound thread keeps its billing identity and ledger across storage handles', async () => {
  const auth = {
    session: ({ user }) => ({
      scope: ['room', user],
      billingScope: ['tenant', user],
      authorize: async () => ({ accessVersion: '1', credentialVersion: '1', context: { user } }),
    }),
  };
  const tools = authorizedTools(auth, {}, ({ user }) => ({
    budget: { limitTokens: user === 'trial' ? 0 : 10000 },
  }));
  const agent = createAgent({ model, tools });
  const principal = { user: 'trial' };
  const chat = agent.startThread({ principal });
  principal.user = 'paid';
  assert.equal((await chat.run('hi')).errorCode, 'budget_exceeded');
  const storage = { conversations: core.memoryThreadStore() };
  const one = await agent.run('hi', { principal });
  for (const n of [2, 3]) {
    const turn = await agent.threads(storage).run('hi', { principal });
    assert.equal(turn.budget.usedTokens, n * one.usage.totalTokens);
  }
});

test('only explicit shared accounts continue the former unnamed agent ledger', async () => {
  const store = memoryBudgetStore();
  await store.update(JSON.stringify(['default']), account => {
    account.tokens = 100;
  });
  const budget = { limitTokens: 100, store };
  const agent = createAgent({ model });
  const scope = ['shop', 'user'];
  assert.equal(
    (await agent.run('hi', { scope, budget: { ...budget, accountId: core.sharedAccount } })).errorCode,
    'budget_exceeded',
  );
  assert.equal((await agent.run('hi', { scope, budget })).finishReason, 'completed');
});
test('an authenticated set cannot be copied, rebound or mixed with another issuer', () => {
  const auth = {
    session() {
      throw Error('unused');
    },
  };
  const left = authorizedTools(auth, {});
  const right = authorizedTools({ ...auth }, {});
  assert.deepEqual(Object.keys(left), []);
  assert.throws(() => authorizedTools(auth, left), /rebind/);
  for (const tools of [{ ...left }, { ...left, ...right }, { alias: left }])
    assert.throws(() => createAgent({ model, tools }));
});

test('a request can tighten the current plan but cannot raise its ceiling', async () => {
  let maxTokens = 0;
  const auth = {
    session: user => ({
      scope: [user],
      authorize: async () => ({ accessVersion: '1', credentialVersion: '1', context: { user } }),
    }),
  };
  const tools = authorizedTools(auth, {}, () => ({ budget: { limitTokens: 10000 }, limits: { maxTokens } }));
  const thread = createAgent({ model, tools }).startThread({ principal: 'user' });
  assert.equal((await thread.run('hi', { limits: { maxTokens: 10000 } })).errorCode, 'budget_exceeded');
  maxTokens = 10000;
  assert.equal((await thread.run('hi', { limits: { maxTokens: 0 } })).errorCode, 'budget_exceeded');
  assert.equal((await thread.run('hi')).finishReason, 'completed');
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
test('load the plan from the current application context after authorization', async () => {
  let allowed = true,
    limit = 0,
    loads = 0;
  const auth = {
    session: () => ({
      scope: ['s'],
      authorize: async () =>
        allowed ? { context: { member: 'alice' }, credentialVersion: '1', accessVersion: '1' } : null,
    }),
  };
  const tools = authorizedTools(auth, {}, async ({ member }) => {
    loads++;
    assert.equal(member, 'alice');
    return { budget: { limitTokens: limit } };
  });
  const chat = createAgent({ model, tools }).startThread({ principal: 'a' });
  assert.equal((await chat.run('hi')).errorCode, 'budget_exceeded');
  limit = 10000;
  assert.equal((await chat.run('hi')).finishReason, 'completed');
  allowed = false;
  assert.equal((await chat.run('hi')).errorCode, 'forbidden');
  assert.equal(loads, 2);
});

test('missing and failed plans stop inference and cannot reuse a previous allowance', async () => {
  let calls = 0;
  const auth = {
    session: () => ({
      scope: ['shop'],
      authorize: async () => ({ context: {}, accessVersion: '1', credentialVersion: '1' }),
    }),
  };
  const failure = async () => {
    throw Error('unavailable');
  };
  for (const plan of [failure, async () => null, async () => ({})]) {
    const tools = authorizedTools(auth, {}, plan);
    const agent = createAgent({
      model: {
        ...model,
        transport() {
          calls++;
          return model.transport();
        },
      },
      tools,
    });
    const result = await agent.run('hi', { principal: 'user' }).catch(error => ({ errorCode: error.message }));
    assert.ok(result.errorCode);
  }
  assert.equal(calls, 0);
});
