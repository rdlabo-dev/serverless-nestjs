import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAICompatible } from '@agent-inside/core/provider';

const tool = { name: 'stock', description: 'inventory', parameters: { type: 'object' } };
const usage = { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10, cost: '0.01' };
function response(name, args, finish_reason = 'tool_calls') {
  const message = { tool_calls: [{ type: 'function', id: 'call1', function: { name, arguments: args } }] };
  return Response.json({ choices: [{ finish_reason, message }], usage });
}
test('compatible generation and independent review share the existing provider contract', async t => {
  const provider = openAICompatible({ baseURL: 'https://example.org/v1/', apiKey: 'test', model: 'gen', reviewer: 'judge' });
  const { transport, jev } = provider(provider.models);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://example.org/v1/chat/completions');
    const body = JSON.parse(init.body);
    requests.push(body);
    return body.model === 'judge' ? response('decide', '{"review":{"choice":"accept"}}') : response('stock', '{"sku":"red"}');
  });
  const input = [{ role: 'user', content: 'stock?' }];
  const result = await transport({ model: 'gen', input, tools: [tool], required: 'stock', maxOutputTokens: 40 });
  assert.deepEqual(result.calls, [{ id: 'call1', name: 'stock', args: { sku: 'red' } }]);
  assert.equal(result.cost, 0.01);
  assert.deepEqual(requests[0].messages, input);
  assert.equal(requests[0].max_completion_tokens, 40);
  assert.equal(requests[0].tool_choice.function.name, 'stock');
  const review = await jev({ state: {}, questions: { review: { type: 'choice', instructions: 'Review', criteria: { accept: 'correct' } } } });
  assert.equal(review.answers.review.choice, 'accept');
  assert.equal(review.tokens, 10);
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
  assert.deepEqual(requests[0].tools.map(t => t.function.name), ['decide']);
});

test('cancellation and rate limits stay visible to the runtime', async t => {
  const provider = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen' });
  const { transport } = provider(provider.models);
  const query = { model: 'gen', input: [], tools: [tool] };
  const send = t.mock.method(globalThis, 'fetch', async () =>
    new Response('', { status: 429, headers: { 'Retry-After': '1' } }));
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
  await assert.rejects(transport({ model: 'gen', input: [], tools: [tool], signal: controller.signal }),
    { name: 'AbortError' });
});

test('agent routes, generates a terminal call and independently reviews it', async t => {
  const { createAgent } = await import('@agent-inside/core');
  const provider = openAICompatible({ baseURL: 'https://example.org', apiKey: 'test', model: 'gen', reviewer: 'judge' });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body);
    requests.push(body.model);
    if (body.model === 'gen') return response('answer_question', '{"message":"12 bottles"}');
    const { questions } = JSON.parse(body.messages[1].content);
    return response('decide', JSON.stringify(questions.difficulty
      ? { difficulty: { choice: 'routine', confidence: 1 } }
      : { review: { choice: 'accept' } }));
  });
  const result = await createAgent({ provider }).run('Stock?');
  assert.equal(result.text, '12 bottles');
  assert.equal(result.usage.totalTokens, 30);
  assert.deepEqual(requests, ['judge', 'gen', 'judge']);
});
