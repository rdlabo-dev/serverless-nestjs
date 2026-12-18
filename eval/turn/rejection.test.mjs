import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from './workers.mjs';

const read = { type: 'function_call', name: 'active', arguments: '{"day":0}' };

function repeat(output, parallel = 1, choice = 'accept', tokens = 10) {
  return compare(
    {
      async run(_, body) {
        if (body.questions)
          return {
            answers: { review: { type: 'choice', choice, confidence: 1 } },
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        return { status: 'completed', usage: { total_tokens: tokens }, output };
      },
    },
    'qa',
    'test',
    parallel,
  );
}

test('a duplicate pair records one rejection per generation with the same public reason', async () => {
  for (const row of await repeat([read, read], 2)) {
    assert.equal(row.error, 'exhausted');
    assert.deepEqual(row.calls, []);
    const reason = 'multiple_calls';
    assert.deepEqual(
      row.events.map(e => e.rejection),
      Array(5).fill(reason),
      row.engine,
    );
  }
});

test('a completed read rejects later proposals without a second dispatch', async () => {
  for (const row of await repeat([read])) {
    assert.equal(row.calls.length, 1);
    const reason = 'invalid_arguments';
    assert.deepEqual(
      row.events.filter(e => e.stage === 'generate').map(e => e.rejection),
      [undefined, reason, reason, reason, reason],
      row.engine,
    );
  }
});

test('transport rejections retain their reason and reviews and budgets stay separate', async () => {
  for (const row of await repeat([read, read])) {
    assert.deepEqual(
      row.events.map(e => e.rejection),
      Array(5).fill('multiple_calls'),
    );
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
  const rows = await compare(
    {
      async run() {
        return { status: 401, usage: { total_tokens: 1 } };
      },
    },
    'qa',
    'test',
  );
  for (const row of rows) {
    assert.deepEqual(
      row.events.map(e => e.failure),
      ['authentication'],
    );
    assert.equal(row.events[0].rejection, undefined);
  }
});

test('completed evidence guides retries and still permits a missing read', async () => {
  const invalid = { ...read, name: 'cancelled', arguments: '{"day":42}' };
  for (const batch of [[read], [read, read], [read, invalid], [invalid, read]]) {
    const inputs = { core: [], rust: [] };
    let step, turn;
    const rows = await compare(
      {
        startTurn(next) {
          step = 0;
          turn = next;
        },
        async run(_, body) {
          if (body.questions)
            return {
              answers: { review: { type: 'choice', choice: 'accept', confidence: 1 } },
              usage: { input_tokens: 1, output_tokens: 1 },
            };
          const system = body.input
            .filter(m => m.role === 'system')
            .map(m => m.content)
            .join(' ');
          if (turn.id === 'N005') inputs[turn.engine].push(body.input);
          const feedback = system.includes('already completed');
          step++;
          assert.equal(feedback, step > 1);
          const call =
            step === 3 && feedback
              ? { ...read, name: 'cancelled' }
              : step === 4 && feedback
                ? {
                    ...read,
                    name: 'answer_question',
                    arguments: JSON.stringify({ message: '{"active":3,"cancelled":1}' }),
                  }
                : read;
          return { status: 'completed', usage: { total_tokens: 10 }, output: step === 2 ? batch : [call] };
        },
      },
      'qa',
      'test',
      batch.length,
    );
    assert.deepEqual(inputs.rust, inputs.core);
    for (const row of rows.filter(r => r.id === 'N005')) {
      assert.deepEqual(
        row.calls.map(c => c.name),
        ['active', 'cancelled'],
        row.engine,
      );
      if (batch.length === 2 && batch.every(call => call === read)) {
        const rejection = row.events.filter(e => e.stage === 'generate')[1].rejection;
        assert.equal(rejection, 'multiple_calls', row.engine);
      }
      assert.equal(row.success, true, row.engine);
    }
  }
});

test('unavailable tools and mixed replies take precedence over argument errors in either order', async () => {
  const missing = { ...read, name: 'missing' };
  const invalid = { ...read, arguments: '{"day":42}' };
  const answer = { ...read, name: 'answer_question', arguments: '{"message":"{}"}' };
  for (const batch of [
    [missing],
    [read, missing],
    [answer, missing],
    [invalid, missing],
    [read, answer],
    [invalid, answer],
  ]) {
    const reason = batch.includes(missing) ? 'unavailable' : 'multiple_calls';
    for (const calls of [batch, batch.toReversed()]) {
      for (const row of await repeat(calls, 2)) {
        assert.deepEqual(row.calls, []);
        assert.deepEqual(
          row.events.map(event => event.rejection),
          Array(5).fill(reason),
          row.engine,
        );
      }
    }
  }
});
