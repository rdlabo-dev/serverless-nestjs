import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from './workers.mjs';

const read = { type: 'function_call', name: 'active', arguments: '{"day":0}' };

function repeat(output, parallel = 1, choice = 'accept', tokens = 10) {
  return compare({
    async run(_, body) {
      if (body.questions) return { answers: { review: { type: 'choice', choice, confidence: 1 } },
        usage: { input_tokens: 1, output_tokens: 1 } };
      return { status: 'completed', usage: { total_tokens: tokens }, output };
    },
  }, 'qa', 'test', parallel);
}

test('a duplicate pair records one rejection per generation with its original reason', async () => {
  for (const row of await repeat([read, read], 2)) {
    assert.equal(row.error, 'exhausted');
    assert.deepEqual(row.calls, []);
    const reason = row.engine === 'core' ? 'multiple_calls' : 'duplicate_call';
    assert.deepEqual(row.events.map(e => e.rejection), Array(5).fill(reason), row.engine);
  }
});

test('a completed read rejects later proposals without a second dispatch', async () => {
  for (const row of await repeat([read])) {
    assert.equal(row.calls.length, 1);
    const reason = row.engine === 'core' ? 'invalid_arguments' : 'completed_read';
    assert.deepEqual(row.events.filter(e => e.stage === 'generate').map(e => e.rejection),
      [undefined, reason, reason, reason, reason], row.engine);
  }
});

test('transport rejections retain their reason and reviews and budgets stay separate', async () => {
  for (const row of await repeat([read, read])) {
    assert.deepEqual(row.events.map(e => e.rejection), Array(5).fill('multiple_calls'));
  }
  for (const row of await repeat([read], 1, 'retry')) {
    assert.ok(row.events.some(e => e.verdict === 'retry'));
    assert.ok(row.events.every(e => !e.rejection));
  }
  for (const row of await repeat([read], 1, 'accept', 12000)) {
    assert.equal(row.error, 'budget_exceeded');
    assert.ok(row.events.every(e => !e.rejection));
  }
});

test('a provider failure has no rejected proposal', async () => {
  const rows = await compare({ async run() { return { status: 401, usage: { total_tokens: 1 } }; } }, 'qa', 'test');
  for (const row of rows) {
    assert.deepEqual(row.events.map(e => e.failure), ['authentication']);
    assert.equal(row.events[0].rejection, undefined);
  }
});
