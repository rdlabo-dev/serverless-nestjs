import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAICompatible } from '@agent-inside/core/provider';

const tool = { name: 'stock', description: 'inventory', parameters: { type: 'object' } };
const usage = {
  prompt_tokens: 8,
  prompt_tokens_details: { cached_tokens: 3 },
  completion_tokens: 2,
  total_tokens: 10,
  cost: '0.01',
};
function response(name, args, finish_reason = 'tool_calls') {
  const message = { tool_calls: [{ type: 'function', id: 'call1', function: { name, arguments: args } }] };
  return Response.json({ choices: [{ finish_reason, message }], usage });
}
test('compatible generation and independent review share the existing provider contract', async t => {
  const provider = openAICompatible({
    baseURL: 'https://example.org/v1/',
    apiKey: 'test',
    model: 'gen',
    reviewer: 'judge',
  });
  const { transport, jev } = provider(provider.models);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://example.org/v1/chat/completions');
    const body = JSON.parse(init.body);
    requests.push(body);
    return body.model === 'judge'
      ? response('decide', '{"review":{"choice":"accept"}}')
      : response('stock', '{"sku":"red"}');
  });
  const input = [{ role: 'user', content: 'stock?' }];
  const result = await transport({
    model: 'gen',
    input,
    tools: [tool],
    required: 'stock',
    maxOutputTokens: 40,
  });
  assert.deepEqual(result.calls, [{ id: 'call1', name: 'stock', args: { sku: 'red' } }]);
  assert.equal(result.cost, 0.01);
  assert.deepEqual(requests[0].messages, input);
  assert.equal(requests[0].max_completion_tokens, 40);
  assert.equal(requests[0].tool_choice.function.name, 'stock');
  const review = await jev({
    state: {},
    questions: { review: { type: 'choice', instructions: 'Review', criteria: { accept: 'correct' } } },
  });
  assert.equal(review.answers.review.choice, 'accept');
  assert.equal(review.tokens, 10);
  assert.equal(review.cachedInputTokens, 3);
  assert.equal(requests[1].model, 'judge');
});
test('never dispatch truncated, malformed or unexpected calls', async t => {
  const provider = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  const { transport } = provider(provider.models);
  const replies = [response('stock', '{}', 'length'), response('stock', '{'), response('other', '{}')];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  while (replies.length) {
    const result = await transport({ model: 'gen', input: [], tools: [tool] });
    assert.equal(result.calls?.length ?? 0, 0);
    assert.equal(result.tokens, 10);
  }
});

test('default reviewer uses the generation model, rejects unknown choices and preserves unknown usage', async t => {
  const provider = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  const { jev } = provider(provider.models);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(JSON.parse(init.body));
    const { choices } = await response('decide', '{"review":{"choice":"other"}}').json();
    return Response.json({ choices });
  });
  const result = await jev({ state: {}, questions: { review: { criteria: { accept: 'OK' } } } });
  assert.equal(result.answers.review, undefined);
  assert.equal(result.usageStatus, 'unknown');
  assert.equal(requests[0].model, 'gen');
  assert.deepEqual(
    requests[0].tools.map(t => t.function.name),
    ['decide'],
  );
});

test('cancellation and rate limits stay visible to the runtime', async t => {
  const provider = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  const { transport } = provider(provider.models);
  const query = { model: 'gen', input: [], tools: [tool] };
  const send = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 429, headers: { 'Retry-After': '1' } }),
  );
  await assert.rejects(transport({ ...query, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(send.mock.callCount(), 0);
  const failure = await transport(query);
  assert.equal(failure.reason, 'rate_limit');
  assert.equal(failure.retryAfterMs, 1000);
});

test('abort while reading a response cannot become an unavailable or executable proposal', async t => {
  const provider = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  const { transport } = provider(provider.models);
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    async json() {
      controller.abort();
      throw controller.signal.reason;
    },
  }));
  await assert.rejects(transport({ model: 'gen', input: [], tools: [tool], signal: controller.signal }), {
    name: 'AbortError',
  });
});

test('single model skips difficulty prediction but independently reviews the answer', async t => {
  const { createAgent } = await import('@agent-inside/core');
  const provider = openAICompatible({
    baseURL: 'https://example.org',
    apiKey: 'test',
    model: 'gen',
    reviewer: 'judge',
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body);
    requests.push(body.model);
    if (body.model === 'gen') return response('answer_question', '{"message":"12 bottles"}');
    const { questions } = JSON.parse(body.messages[1].content);
    return response(
      'decide',
      JSON.stringify(
        questions.difficulty ? { difficulty: { choice: 'routine', confidence: 1 } } : { review: { choice: 'accept' } },
      ),
    );
  });
  const result = await createAgent({ model: provider }).run('Stock?');
  assert.equal(result.text, '12 bottles');
  assert.equal(result.usage.totalTokens, 20);
  assert.deepEqual(requests, ['gen', 'judge']);
});

test('review failure keeps the rate limit and partial usage', async t => {
  const p = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { usage: { prompt_tokens: 7, prompt_tokens_details: { cached_tokens: 2 }, cost: 0.01 } },
      { status: 429, headers: { 'Retry-After': '1' } },
    ),
  );
  const result = await p(p.models).jev({ state: {}, questions: { review: { criteria: { accept: 'ok' } } } });
  assert.equal(result.failure, 'rate_limit');
  assert.equal(result.retryAfterMs, 1000);
  assert.equal(result.usageStatus, 'unknown');
  assert.equal(result.tokens, 7);
  assert.equal(result.cachedInputTokens, 2);
  assert.equal(result.cost, 0.01);
});

test('a budgeted run stops on unknown usage and never reports a free completion', async t => {
  const { createAgent } = await import('@agent-inside/core');
  const model = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  const send = t.mock.method(globalThis, 'fetch', async () => {
    const { choices } = await response('answer_question', '{"message":"draft"}').json();
    return Response.json({ choices, usage: { prompt_tokens: 7 } });
  });
  const result = await createAgent({ model }).run('Stock?', { limits: { maxTokens: 100 } });
  assert.equal(send.mock.callCount(), 1);
  assert.equal(result.usage.totalTokens, null);
  assert.equal(result.usage.inputTokens, 7);
  assert.equal(result.finishReason, 'budget_exceeded');
});

function withReview(primary, reviewer) {
  const connection = typeof primary === 'function' ? primary(primary.models) : primary;
  const judge = reviewer(reviewer.models);
  return {
    ...connection,
    models: primary.models,
    jev: input => (input.questions.review ? judge.jev(input) : connection.jev(input)),
  };
}
test('an independent reviewer receives only decision requests and streams no drafts', async t => {
  const { createAgent } = await import('@agent-inside/core');
  const model = openAICompatible({ baseURL: 'https://one.example', apiKey: 'one', model: 'gen' });
  const reviewer = openAICompatible({ baseURL: 'https://two.example', apiKey: 'two', model: 'judge' });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push([url.host, init.headers.Authorization, JSON.parse(init.body).model]);
    return url.host === 'one.example'
      ? response('answer_question', '{"message":"reviewed reply"}')
      : response('decide', '{"review":{"choice":"accept"}}');
  });
  const run = createAgent({ model: withReview(model, reviewer) }).runStreamed('Stock?');
  const events = [];
  for await (const event of run.events) events.push(event);
  assert.deepEqual(sent, [
    ['one.example', 'Bearer one', 'gen'],
    ['two.example', 'Bearer two', 'judge'],
  ]);
  assert.equal(events.at(-1).result.text, 'reviewed reply');
  assert.equal(events.filter(e => e.type === 'run.completed').length, 1);
  assert.ok(!JSON.stringify(events.slice(0, -1)).includes('reviewed reply'));
});

test('wrapping built-in decisions preserves routing and keeps classification on the primary connection', async t => {
  const { createAgent, tool, ToolKind } = await import('@agent-inside/core');
  const primary = openAICompatible({
    baseURL: 'https://one.example',
    apiKey: 'one',
    model: 'gen',
    reviewer: 'router',
  });
  const connection = primary(primary.models);
  const model = { ...connection, models: primary.models, jev: connection.jev.bind(connection) };
  const reviewer = openAICompatible({ baseURL: 'https://two.example', apiKey: 'two', model: 'judge' });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    const questions = body.model === 'gen' ? {} : JSON.parse(body.messages[1].content).questions;
    sent.push([url.host, init.headers.Authorization, body.model, Object.keys(questions).sort()]);
    if (questions.difficulty)
      return response(
        'decide',
        JSON.stringify({
          difficulty: { choice: 'routine', confidence: 1 },
          read: { choice: 'other', confidence: 1 },
        }),
      );
    return body.model === 'gen'
      ? response('answer_question', '{"message":"ok"}')
      : response('decide', '{"review":{"choice":"accept"}}');
  });
  const gen = ['one.example', 'Bearer one', 'gen', []];
  const review = ['two.example', 'Bearer two', 'judge', ['review']];
  await createAgent({ model }).run('Hello');
  assert.deepEqual(sent.splice(0), [gen, ['one.example', 'Bearer one', 'router', ['review']]]);
  const { z } = await import('zod');
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.object({}),
    execute: () => 1,
  });
  await createAgent({ model: withReview(model, reviewer), tools: { stock } }).run('Hello');
  assert.deepEqual(sent, [['one.example', 'Bearer one', 'router', ['difficulty', 'read']], gen, review]);
});

test('a generate-only provider still classifies when the answer model can change', async () => {
  const { createAgent } = await import('@agent-inside/core');
  const { defineProvider } = await import('@agent-inside/core/provider');
  const sent = [];
  const caps = { tools: true, maxOutputTokens: true };
  const model = defineProvider({
    models: { routine: 'small', reasoning: 'large', advanced: 'large' },
    capabilities: { small: caps, large: caps },
    async generate({ model, required, input }) {
      sent.push(model);
      if (required !== 'decide')
        return {
          status: 'calls',
          tokens: 10,
          calls: [{ name: 'answer_question', args: { message: '12 bottles' } }],
        };
      const { questions } = JSON.parse(input[1].content);
      const args = questions.difficulty
        ? { difficulty: { choice: 'advanced', confidence: 1 } }
        : { review: { choice: 'accept' } };
      return { status: 'calls', tokens: 10, calls: [{ name: 'decide', args }] };
    },
  });
  const result = await createAgent({ model }).run('Stock?');
  assert.equal(result.text, '12 bottles');
  assert.equal(result.usage.totalTokens, 30);
  assert.deepEqual(sent, ['small', 'large', 'small']);
});

test('an invalid independent reviewer cannot silently fall back to the primary', async () => {
  const { createAgent } = await import('@agent-inside/core');
  const model = openAICompatible({ baseURL: 'https://one.example', apiKey: 'one', model: 'gen' });
  const reviewer = Object.assign(() => undefined, { models: model.models });
  assert.throws(() => createAgent({ model, reviewer }), /reviewer/);
});

test('an independent reviewer preserves the generation preset output limit capability', async t => {
  const { createAgent } = await import('@agent-inside/core');
  const reviewer = openAICompatible({ baseURL: 'https://two.example', apiKey: 'two', model: 'judge' });
  const limits = [];
  const model = {
    models: { routine: 'gen', reasoning: 'gen', advanced: 'gen' },
    supportsMaxOutputTokens: true,
    async jev({ questions }) {
      assert.ok(questions.difficulty);
      assert.equal(questions.review, undefined);
      return { tokens: 1, answers: { difficulty: { type: 'choice', choice: 'routine', confidence: 1 } } };
    },
    async transport(query) {
      limits.push(query.maxOutputTokens);
      return { status: 'calls', tokens: 10, calls: [{ name: 'answer_question', args: { message: 'ok' } }] };
    },
  };
  const send = t.mock.method(globalThis, 'fetch', async () => response('decide', '{"review":{"choice":"accept"}}'));
  const result = await createAgent({ model: withReview(model, reviewer) }).run('Stock?', {
    limits: { maxOutputTokens: 50 },
  });
  assert.equal(result.finishReason, 'completed');
  assert.deepEqual(
    result.usage.calls.map(c => c.stage),
    ['classify', 'generate', 'review'],
  );
  assert.deepEqual(limits, [50]);
  assert.equal(send.mock.callCount(), 1);
});

test('estimated external reservations stop on unknown usage and settle the full hold', async t => {
  const { createAgent } = await import('@agent-inside/core');
  const { reservedResponseTokens } = await import('@agent-inside/core/structured');
  const model = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  let reserved;
  const settled = [];
  const budget = reservedResponseTokens({
    scope: 'team',
    period: () => 'month',
    limitTokens: 1000000,
    store: {
      async reserve(scope, period, tokens) {
        reserved = tokens;
        return { status: 'reserved', id: 'hold' };
      },
      async settle(scope, period, id, tokens) {
        settled.push(tokens);
      },
    },
  });
  const send = t.mock.method(globalThis, 'fetch', async () => {
    const { choices } = await response('answer_question', '{"message":"draft"}').json();
    return Response.json({ choices, usage: { prompt_tokens: 7 } });
  });
  const result = await createAgent({ model, budget }).run('Stock?');
  assert.equal(send.mock.callCount(), 1);
  assert.equal(result.finishReason, 'budget_exceeded');
  assert.equal(result.usage.totalTokens, null);
  assert.ok(reserved > 7);
  assert.deepEqual(settled, [reserved]);
});

test('a compatible reviewer cannot approve a portable write or reuse a changed preview', async t => {
  const { createAgent, tool } = await import('@agent-inside/core');
  const { z } = await import('zod');
  const { lockedStore } = await import('./action-fixture.mjs');
  const model = openAICompatible({
    baseURL: 'https://example.org',
    apiKey: 'test',
    model: 'gen',
    reviewer: 'judge',
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.model === 'gen') return response('reserve', '{"sku":"red"}');
    return response('decide', '{"review":{"choice":"accept"}}');
  });
  let fee = 0;
  const writes = [];
  const reserve = tool({
    kind: 'action',
    title: 'Wine reservation',
    description: 'Reserve stock',
    inputSchema: z.strictObject({ sku: z.string() }),
    approval: 'required',
    preview: () => ({ revision: 'private-r1', summary: 'Reserve red', changes: { fee: { after: fee } } }),
    execute: ({ sku }, { expectedVersion, idempotencyKey }) => writes.push({ sku, expectedVersion, idempotencyKey }),
  });
  const agent = createAgent({
    model,
    tools: { reserve },
    execution: { interrupts: true, version: '1' },
    storage: { conversations: lockedStore() },
  });
  const thread = agent.startThread({ scope: ['shop', 'alice'] });
  const first = await thread.run('Reserve red');
  assert.equal(first.finishReason, 'interrupted');
  fee = 3000;
  const next = await thread.resume({ interruptId: first.interrupt.interruptId, approved: true });
  assert.equal(next.finishReason, 'interrupted');
  assert.equal(next.interrupt.title, 'Wine reservation');
  assert.equal(next.interrupt.changes.fee.after, fee);
  assert.notEqual(next.interrupt.interruptId, first.interrupt.interruptId);
  assert.deepEqual(writes, []);
  const { interruptId } = next.interrupt;
  assert.equal((await thread.resume({ interruptId, approved: true })).finishReason, 'completed');
  assert.deepEqual(writes, [{ sku: 'red', expectedVersion: 'private-r1', idempotencyKey: interruptId }]);
  assert.deepEqual(
    requests.map(r => r.model),
    ['gen', 'judge'],
  );
  assert.doesNotMatch(JSON.stringify(requests), /private-r1|idempotencyKey|interruptId/);
});

test('openAICompatible rejects an empty model even when reviewer is provided', () => {
  assert.throws(
    () => openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: '   ', reviewer: 'judge' }),
    TypeError,
  );
  assert.throws(
    () => openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen', reviewer: '   ' }),
    TypeError,
  );
  assert.throws(
    () => openAICompatible({ baseURL: 'https://user:pass@example.org', apiKey: 'test', model: 'gen' }),
    TypeError,
  );
  assert.throws(
    () => openAICompatible({ baseURL: 'https://user@example.org', apiKey: 'test', model: 'gen' }),
    TypeError,
  );
});
