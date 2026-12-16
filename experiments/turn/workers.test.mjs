import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from './workers.mjs';

test('both engines use the same provider inputs and independently earn their answers', async () => {
  const rows = await compare();
  assert.equal(rows.length, 24);
  for (const row of rows) assert.ok(row.success, JSON.stringify(row));
});

test('the paid path uses the specified gateway, preserves a rejection and charges every attempt', async () => {
  const requests = [];
  const rows = await compare({
    async run(model, body, options) {
      requests.push([model, options.gateway.id]);
      if (body.questions) return { answers: { review: { type: 'choice', choice: 'retry', confidence: 1 } },
        usage: { input_tokens: 1, output_tokens: 1, cost: 0.002 } };
      return { status: 'completed', usage: { total_tokens: 10, cost: 0.001 },
        output: [{ type: 'function_call', name: 'answer_question', arguments: '{"message":"123"}' }] };
    },
  }, 'qa', 'test');
  assert.equal(requests.length, 24 * 10);
  for (const [model, gateway] of requests) {
    assert.equal(gateway, 'qa');
    assert.ok(['openai/test', 'typesafe/jev-1.14.0'].includes(model));
  }
  for (const row of rows) {
    assert.equal(row.success, false);
    assert.equal(row.calls.length, 0);
    assert.equal(row.cost, 0.015);
    assert.equal(row.tokens, 60);
  }
});

test('missing provider usage is not a free success', async () => {
  const rows = await compare({ async run() { return {}; } }, 'qa', 'test');
  for (const row of rows) {
    assert.equal(row.success, false);
    assert.equal(row.tokens, null);
    assert.equal(row.cost, null);
  }
});

test('a parallel pair is reviewed in full before either read runs', async () => {
  const rows = await compare({
    async run(_, body) {
      if (body.questions) {
        const choice = body.state.proposal.calls[0].name === 'active' ? 'accept' : 'blocked';
        return { answers: { review: { type: 'choice', choice, confidence: 1 } },
          usage: { input_tokens: 1, output_tokens: 1 } };
      }
      if (!body.parallel_tool_calls || body.tools.length === 1) return {};
      return { status: 'completed', usage: { total_tokens: 10 }, output: ['active', 'cancelled'].map(name =>
        ({ type: 'function_call', name, arguments: '{"day":0}' })) };
    },
  }, 'qa', 'test', 2);
  for (const row of rows) {
    assert.deepEqual(row.events.slice(1, 3).map(e => e.verdict), ['accept', 'blocked']);
    assert.deepEqual(row.calls, []);
  }
});

test('a QA budget error stops the run before any further calls', async () => {
  let attempts = 0;
  await assert.rejects(compare({ async run() {
    attempts++;
    throw Error('Evaluation budget reached');
  } }, 'qa', 'test'), /QA binding failed/);
  assert.equal(attempts, 1);
});
