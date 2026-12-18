import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { monthlyBudget, memoryBudgetStore } from '@agent-inside/core';
import { createStructuredAgent } from '../dist/agent/response.js';
import { modelHistory, encryptedConversation, ReplyTool } from '@agent-inside/core/structured';
import { defineRead, defineAction, defineProposal } from '../dist/tools/terminal.js';

function choice(choice) {
  return { choice, type: 'choice', confidence: 1 };
}
const models = { routine: 'small', reasoning: 'middle', advanced: 'large' };
const schema = z.strictObject({ day: z.number().int() });
function fixture(steps, verdicts = [], read = 'other') {
  const queries = [];
  const provider = {
    jev: async ({ questions }) => ({
      tokens: 1,
      cost: 0.001,
      answers: questions.difficulty
        ? { difficulty: choice('routine'), read: choice(read) }
        : { review: choice(verdicts.shift() ?? 'accept') },
    }),
    async transport(query) {
      queries.push(query);
      const [name, args] = steps.shift();
      return { status: 'calls', calls: [{ name, args }], tokens: 2, cost: 0.005 };
    },
  };
  return { queries, provider };
}
function answer(message) {
  return [ReplyTool.Answer, { message }];
}
test('composes multiple read results, keeps evidence private and recalls it on the next turn', async () => {
  const { queries, provider } = fixture([
    ['stock', { day: 1 }],
    ['sales', { day: 1 }],
    answer('seven'),
    answer('previously seven'),
  ]);
  let state;
  const memory = {
    load: async () => state,
    async save(next) {
      state = next;
    },
  };
  const assistant = createStructuredAgent({
    provider,
    models,
    memory,
    tools: [
      defineRead('stock', 'Inventory', schema, () => ({ bottles: 3 })),
      defineRead('sales', 'Sales', schema, () => ({ sold: 4 })),
    ],
  });
  const first = await assistant.run('stock and sales?');
  assert.deepEqual(first.reply, { message: 'seven' });
  assert.deepEqual(
    queries.map(q => q.model),
    ['small', 'small', 'small'],
  );
  assert.equal(state.history.observations[0].tools.length, 2);
  const combined = JSON.stringify(queries[2].input);
  assert.ok(combined.includes('sold') && combined.includes('bottles'));
  const prior = await assistant.run('what was the basis?');
  assert.deepEqual(prior.reply, { message: 'previously seven' });
  assert.ok(JSON.stringify(queries[3].input).includes('pastObservations'));
});

test('a bad argument stays on the same read, a missing detail asks without executing', async () => {
  const { provider, queries } = fixture(
    [
      ['stock', { day: 1 }],
      ['stock', { day: 2 }],
      [ReplyTool.Ask, { message: 'Which day?', options: [] }],
    ],
    ['arguments', 'clarify', 'accept'],
    'stock',
  );
  const unexpected = () => assert.fail('no read before acceptance');
  const assistant = createStructuredAgent({
    provider,
    models,
    tools: [defineRead('stock', 'Stock', schema, unexpected), defineRead('sales', 'Sales', schema, unexpected)],
  });
  assert.equal((await assistant.run('stock?')).reply.message, 'Which day?');
  assert.deepEqual(
    queries.map(q => q.model),
    ['small', 'small', 'small'],
  );
  assert.deepEqual(
    queries.map(q => q.tools.map(t => t.name)),
    [['stock'], ['stock'], [ReplyTool.Ask]],
  );
});

test('a proposal cannot self-confirm and an approved change gets only validated values', async () => {
  const call = { name: 'change', args: { day: 2 } };
  const proposal = defineProposal('change', 'Change', schema);
  assert.equal((await proposal.execute(call)).status, 'proposed');
  let writes = 0;
  function change(approval) {
    return defineAction('change', 'Change', schema, {
      approval: approval ? 'not_required' : 'required',
      async preview(args) {
        args.day = 99;
        return { revision: '1', summary: 'Change', changes: {} };
      },
      async execute(args) {
        writes++;
        return args.day;
      },
    });
  }
  assert.equal((await change(false).execute(call)).status, 'confirmation_required');
  assert.equal(await change(true).execute({ ...call, args: { day: 2, approved: true } }), undefined);
  assert.equal(writes, 0);
  assert.equal((await change(true).execute(call)).result, 2);
  assert.equal(writes, 1);
});

test('budget holds are scoped, settled once and charged to their original UTC month', async () => {
  const store = memoryBudgetStore();
  let date = new Date('2026-12-31T23:59:59Z');
  function create(scope) {
    return monthlyBudget({
      scope,
      store,
      monthlyTokens: 100,
      maxTurnTokens: 80,
      monthlyUSD: 1,
      reserveUSD: 0.8,
      now: () => date,
    });
  }
  const a = create('venue1');
  const [first, denied] = await Promise.all([a.reserve(80), create('venue1').reserve(80)]);
  assert.equal(denied.reply.status, 429);
  assert.equal((await create('venue2').snapshot()).tokens, 0);
  date = new Date('2027-01-01T00:00:00Z');
  await Promise.all([first.settle({ totalTokens: 13, cost: 0.15 }), first.settle({ totalTokens: 13, cost: 0.15 })]);
  assert.equal((await a.snapshot()).tokens, 0);
  date = new Date('2026-12-31T23:59:59Z');
  assert.deepEqual(await a.snapshot(), { tokens: 13, usd: '0.15', unpriced: 0, holds: {} });
  const second = await a.reserve(80);
  await second.settle({ totalTokens: 1, cost: null });
  assert.equal((await a.reserve(1)).reply.status, 429);
});

test('metering records rejected attempts and escalations without overriding prices', async () => {
  const history = modelHistory();
  const prices = {
    small: { input: 1, output: 2 },
    middle: { input: 2, output: 4 },
    large: { input: 4, output: 8 },
  };
  const budget = monthlyBudget({ monthlyTokens: 200, maxTurnTokens: 50 });
  for (let i = 0; i < 11; i++) {
    const { provider, queries } = fixture([answer('bad'), answer('ok')], ['retry', 'accept']);
    const assistant = createStructuredAgent({
      provider,
      models,
      modelHistory: history,
      rates: prices,
      budget,
    });
    await assistant.run('hello');
    assert.deepEqual(
      queries.map(q => q.model),
      ['small', 'middle'],
    );
  }
  const row = await budget.snapshot();
  assert.equal(row.tokens, 77);
  assert.equal(row.usd, '0.143');
  assert.deepEqual(modelHistory(history.snapshot()).snapshot(), row.outcomes);
  assert.equal(row.outcomes['["routine","small"]'].attempts, 11);
  assert.equal(row.outcomes['["routine","small"]'].accepted, 0);
  assert.equal(row.outcomes['["routine","middle"]'].accepted, 11);
  assert.equal(prices.small.successRate, undefined);
});
test('an exception releases a reservation after charging completed steps', async () => {
  const { provider } = fixture([]);
  const budget = monthlyBudget({ monthlyTokens: 100, maxTurnTokens: 60 });
  const events = [];
  await assert.rejects(createStructuredAgent({ models, provider, budget, onEvent: e => events.push(e) }).run('fail'));
  assert.equal(events.at(-1).type, 'run.completed');
  assert.equal(events.at(-1).totalTokens, null);
  const { outcomes, ...balance } = await budget.snapshot();
  assert.deepEqual(balance, { tokens: 1, usd: '0.001', unpriced: 1, incompleteTokens: true, holds: {} });
  assert.equal((await budget.reserve(1)).reply.status, 429);
  assert.equal(outcomes['["routine","small"]'].attempts, 0);
});
test('encrypted memory binds ciphertext to its scope and serializes separate assistants sharing the store', async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  let bytes;
  function store(scope) {
    return encryptedConversation({
      scope,
      key,
      load: async () => bytes,
      async save(value) {
        bytes = value;
      },
    });
  }
  const memory = store('one');
  const ask = (text, reply) =>
    createStructuredAgent({ models, memory, provider: fixture([answer(reply)]).provider }).run(text);
  await Promise.all([ask('first', 'a'), ask('second', 'b')]);
  assert.deepEqual((await memory.load()).recent, ['first', 'a', 'second', 'b']);
  assert.ok(!new TextDecoder().decode(bytes).includes('first'));
  await assert.rejects(store('two').load());
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(memory.load());
});

test('a missing fact can trigger a second read without offering actions or repeating the first', async () => {
  const { queries, provider } = fixture(
    [['stock', { day: 0 }], answer('guess'), ['sales', { day: 0 }], answer('verified')],
    ['accept', 'lookup', 'accept', 'accept'],
    'stock',
  );
  let stockReads = 0;
  const result = await createStructuredAgent({
    models,
    provider,
    tools: [
      defineRead('stock', 'Stock', schema, () => {
        stockReads++;
        return 8;
      }),
      defineRead('sales', 'Sales', schema, () => 3),
    ],
  }).run('available?');
  assert.equal(stockReads, 1);
  assert.equal(result.reply.message, 'verified');
  assert.deepEqual(
    queries[2].tools.map(t => t.name),
    ['stock', 'sales'],
  );
  assert.deepEqual(
    queries.map(q => q.model),
    ['small', 'small', 'small', 'small'],
  );
});

test('the price catalog caches pages and excludes non-tool tariffs and unknown prices', async () => {
  const { catalogRates } = await import('@agent-inside/core/openrouter');
  let calls = 0;
  const prices = catalogRates({
    async *list() {
      calls++;
      const pricing = { prompt: '0.000001', completion: '0.000002', inputCacheRead: '0' };
      yield {
        result: {
          data: [
            { id: 'small', pricing, supportedParameters: ['tools'] },
            { id: 'chat', pricing, supportedParameters: [] },
          ],
        },
      };
      yield {
        result: {
          data: [{ id: 'middle', pricing: { ...pricing, completion: '-1' }, supportedParameters: ['tools'] }],
        },
      };
    },
  });
  const [a, b] = await Promise.all([prices(), prices()]);
  assert.equal(calls, 1);
  assert.deepEqual({ ...a }, { small: { input: 1, output: 2, cachedInput: 0 } });
  assert.deepEqual(a, b);
});

test('a custom transcript separates UI events, projected evidence and private display text', async () => {
  const { transcriptFormat, taggedDialogue, visibleTurnIds } = await import('@agent-inside/core/context');
  const tags = { user: 'Q ', assistant: 'A ', events: ['Click '] };
  assert.throws(() => taggedDialogue({ ...tags, assistant: 'Q answer ' }), TypeError);
  const chat = transcriptFormat({
    tags,
    maxTextLength: 200,
    metadata: day => ({ day }),
    facts: row => ({ count: row.count }),
  });
  const rows = [
    { id: 'q', speaker: 'user', time: 1, text: 'stock?', channel: 'inbox' },
    { id: 'a', speaker: 'assistant', time: 2, text: 'private', context: 'in stock', replyTo: 'q', count: 2 },
  ];
  assert.deepEqual(
    chat.restore(rows, 'stock?', String, row => row.channel === 'other'),
    [],
  );
  const history = chat.restore(rows, 'stock?', String);
  const packed = chat.pack([...history, 'Click next', 'Q again?']);
  assert.equal(JSON.stringify(packed).includes('private'), false);
  assert.deepEqual([...visibleTurnIds(packed)], ['q', 'a']);
  const { latest, previousTurn, previousReply, events, replies } = chat.inspect(packed);
  assert.equal(latest, 'again?');
  assert.equal(previousTurn, 1);
  assert.equal(previousReply, replies.get(1));
  for (const intervening of ['Q unrelated', 'A no observation']) {
    const next = chat.inspect({
      ...packed,
      messages: [...packed.messages, intervening, 'Click save', 'Q why?'],
    });
    assert.equal(next.previousReply, undefined);
    assert.deepEqual(next.replies.get(1), previousReply);
  }
  assert.deepEqual(events, [{ event: 'Click next', turn: 2 }]);
  assert.deepEqual([...replies], [[1, { count: 2, origin: { day: '2', time: 2, id: 'a' } }]]);
  assert.equal(chat.parse('Click save'), undefined);
  assert.deepEqual(chat.parse('A verified'), { role: 'assistant', content: 'verified' });
});

test('external token holds settle only once under the original scope and billing period', async () => {
  const { reservedResponseTokens } = await import('@agent-inside/core/structured');
  const calls = [];
  let period = 'last',
    status = 'reserved';
  assert.throws(() => reservedResponseTokens({ limit: 200 }), /Invalid token allowance/);
  const budget = reservedResponseTokens({
    scope: 'team',
    period: () => period,
    limitTokens: 200,
    maxOutputTokens: 50,
    store: {
      async reserve(...args) {
        calls.push(args);
        return { status, id: 'a' };
      },
      async settle(...args) {
        calls.push(args);
      },
    },
  });
  const hold = await budget.reserve(20);
  period = 'next';
  await Promise.all([hold.settle({ totalTokens: 18 }), hold.settle({ totalTokens: 99 })]);
  assert.deepEqual(calls, [
    ['team', 'last', 20, 200],
    ['team', 'last', 'a', 18],
  ]);
  for (status of ['limit', 'busy']) {
    const { reply } = await budget.reserve(12);
    assert.equal(reply.status, 429);
    const error = await reply.json();
    assert.equal(error.code, status === 'busy' ? 'budget_busy' : 'budget_exceeded');
    assert.ok(error.message);
  }
});

test('identity fact projection cannot expose transcript internals and mixed tags keep the latest user message', async () => {
  const { transcriptFormat } = await import('@agent-inside/core/context');
  const chat = transcriptFormat({
    tags: { user: 'U:', assistant: 'A:', events: ['UI:'] },
    maxTextLength: 200,
    metadata: () => ({}),
    facts: row => row,
  });
  const rows = [
    { id: 'q', time: 1, speaker: 'user', text: 'one' },
    {
      id: 'a',
      time: 2,
      speaker: 'assistant',
      text: 'private',
      context: 'public',
      replyTo: 'q',
      count: 3,
      turn: 99,
      origin: { id: 'forged' },
      checkpoint: { through: 'past', summary: 'private' },
    },
  ];
  const packed = chat.pack([...chat.restore(rows, 'second', String), 'second', 'UI:clicked']);
  assert.equal(chat.inspect(packed).latest, 'second');
  assert.deepEqual(packed.messages, ['U:one', 'A:public', 'second', 'UI:clicked']);
  assert.deepEqual(packed.observations[1], { turn: 1, count: 3, origin: { id: 'a', time: 2 } });
  assert.ok(!JSON.stringify(packed).includes('private'));
});

test('a stalled OpenRouter catalog cannot poison subsequent price lookups', async () => {
  const { catalogRates } = await import('@agent-inside/core/openrouter');
  let calls = 0;
  const prices = catalogRates({
    async *list(_input, { timeoutMs }) {
      assert.equal(timeoutMs, 1000);
      if (++calls === 1) await new Promise(() => {});
      yield {
        result: {
          data: [
            {
              id: 'small',
              pricing: { prompt: '0.000001', completion: '0.000002' },
              supportedParameters: ['tools'],
            },
          ],
        },
      };
    },
  });
  assert.deepEqual(await prices(), {});
  assert.deepEqual((await prices()).small, { input: 1, output: 2 });
  assert.equal(calls, 2);
});

test('projected evidence keeps original dialogue indices and excludes events and private fields', async () => {
  const { transcriptFormat } = await import('@agent-inside/core/context');
  const format = transcriptFormat({
    tags: { user: 'U ', assistant: 'A ', events: ['E '] },
    maxTextLength: 100,
    metadata: () => ({}),
    facts: () => ({}),
  });
  const origin = { id: 'a1', time: 10 };
  const input = {
    messages: ['U count', 'E click', 'A seven', 'U why'],
    observations: [{ turn: 2, origin, secret: 'private' }],
  };
  const seen = [];
  const messages = format.dialogue(input, turn => {
    seen.push(turn);
    return { count: 7 };
  });
  assert.deepEqual(seen, [2]);
  assert.equal(messages.length, 3);
  assert.deepEqual(JSON.parse(messages[1].content), { origin, reply: 'seven', readTurn: 2, count: 7 });
  assert.throws(() => format.dialogue(input, () => ({ readTurn: 0 })), TypeError);
});

test('expired reservations release tokens and USD, late usage settles once in the original month', async () => {
  const store = memoryBudgetStore();
  let time = Date.UTC(2026, 11, 31, 23, 59, 30);
  const config = {
    store,
    maxTurnTokens: 100,
    monthlyTokens: 100,
    monthlyUSD: 1,
    reserveUSD: 1,
    holdTtlMs: 1000,
    now: () => new Date(time),
  };
  const a = monthlyBudget(config),
    b = monthlyBudget(config);
  assert.throws(() => monthlyBudget({ ...config, holdTtlMs: 0 }), RangeError);
  const old = await a.reserve(100);
  assert.deepEqual(Object.values((await b.snapshot()).holds), [
    { tokens: 100, usd: 1, createdAt: time, expiresAt: time + 1000 },
  ]);
  time += 999;
  assert.equal((await b.reserve(1)).reply.status, 429);
  time++;
  const replacement = await b.reserve(100);
  assert.equal(replacement.grantedTokens, 100);
  assert.equal(Object.keys((await a.snapshot()).holds).length, 1);
  time += 60000;
  await Promise.all([old.settle({ totalTokens: 19, cost: 0.2 }), old.settle({ totalTokens: 90, cost: 1 })]);
  assert.equal((await a.snapshot()).tokens, 0);
  time -= 60000;
  assert.equal((await a.snapshot()).tokens, 19);
  assert.equal((await a.snapshot()).usd, '0.2');
  assert.equal(Object.keys((await a.snapshot()).holds).length, 1);
  await replacement.settle({ totalTokens: 90, cost: 0.4 });
  assert.equal((await a.snapshot()).tokens, 109);
  assert.equal((await a.reserve(1)).reply.status, 429);
});

test('encrypted exchanges expire together and reject partial or delayed records', async t => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  let bytes;
  const expiresAt = Date.now() + 30000;
  const store = encryptedConversation({
    scope: 'a',
    key,
    expiresAt,
    load: async () => bytes,
    async save(b) {
      bytes = b;
    },
  });
  const messages = ['red', '12'];
  const state = {
    history: {
      messages,
      observations: [{ turn: 1, tools: [{ name: 'stock', args: { sku: 'red' }, result: 12 }] }],
    },
    recent: messages,
  };
  await store.save(state);
  const full = bytes;
  bytes = full.slice(0, -3);
  await assert.rejects(store.load());
  bytes = full;
  assert.deepEqual(await store.load(), state);
  await assert.rejects(store.save({ ...state, history: { messages: ['red'] } }));
  t.mock.method(Date, 'now', () => expiresAt);
  assert.equal(await store.load(), undefined);
  await assert.rejects(store.save(state));
});

test('dollar reservations admit exact decimal boundaries across pending and settled work', async () => {
  const store = memoryBudgetStore();
  const account = reserveUSD => monthlyBudget({ monthlyUSD: 0.3, maxTurnTokens: 10, reserveUSD, store });
  const a = await account(0.1).reserve(1);
  const b = await account(0.2).reserve(1);
  assert.equal((await account(1e-18).reserve(1)).reply.status, 429);
  await a.settle({ totalTokens: 1, cost: 0.1 });
  await b.settle({ totalTokens: 1, cost: 0.2 });
  assert.equal((await account(0.1).snapshot()).usd, '0.3');
  assert.equal((await account(1e-18).reserve(1)).reply.status, 429);
});

test('a small settled charge is retained alongside a much larger charge', async () => {
  const budget = monthlyBudget({ maxTurnTokens: 10, monthlyUSD: 2, reserveUSD: 1 });
  for (const cost of [1e-18, 1]) {
    const grant = await budget.reserve(1);
    await grant.settle({ totalTokens: 1, cost });
  }
  assert.equal((await budget.snapshot()).usd, '1.000000000000000001');
  assert.equal((await budget.reserve(1)).reply.status, 429);
});

test('unpriced records cannot erase reported charges or override the settlement total', async () => {
  for (const cost of [undefined, { amount: '0', currency: 'USD' }]) {
    const budget = monthlyBudget({ maxTurnTokens: 1, monthlyUSD: 1, reserveUSD: 1 });
    const grant = await budget.reserve(1);
    const result = grant.settle({
      totalTokens: 1,
      cost: 1,
      calls: [{ tokens: 1, cost: 1 }],
      entries: [{ unit: 'token', cost }],
    });
    if (cost) await assert.rejects(result, /Inconsistent/);
    else {
      await result;
      assert.equal((await budget.snapshot()).usd, '1');
    }
    assert.equal((await budget.reserve(1)).reply.status, 429);
  }
});

test('a malformed persisted dollar balance cannot escape as a typed snapshot', async () => {
  const store = {
    async update(_, work) {
      return work({ tokens: 0, usd: 0.2, unpriced: 0, holds: {} });
    },
  };
  const budget = monthlyBudget({ store, maxTurnTokens: 1, monthlyUSD: 1, reserveUSD: 1 });
  await assert.rejects(budget.snapshot(), /decimal USD/);
});

test('an empty call list cannot suppress a billed token record', async () => {
  const budget = monthlyBudget({ maxTurnTokens: 1, monthlyUSD: 1, reserveUSD: 1 });
  const grant = await budget.reserve(1);
  await assert.rejects(
    grant.settle({
      totalTokens: 0,
      cost: 0,
      calls: [],
      entries: [{ unit: 'token', cost: { currency: 'USD', amount: '1' } }],
    }),
    /Inconsistent/,
  );
  assert.equal((await budget.reserve(1)).reply.status, 429);
});

test('a successful replacement read ends the read-only repair', async () => {
  const { provider, queries } = fixture(
    [['stock', { day: 0 }], ['sales', { day: 0 }], answer('Seven sold')],
    ['lookup', 'accept', 'accept'],
    'stock',
  );
  const executed = [];
  const agent = createStructuredAgent({
    provider,
    models,
    tools: [
      defineRead('stock', 'Stock', schema, () => executed.push('stock')),
      defineRead('sales', 'Sales', schema, () => {
        executed.push('sales');
        return 7;
      }),
    ],
  });
  const result = await agent.run('How many sold?');
  assert.deepEqual(executed, ['sales']);
  assert.ok(queries[2].tools.some(tool => tool.name === ReplyTool.Answer));
  assert.deepEqual(result.reply, { message: 'Seven sold' });
});
