import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from './run.js';
import { partySize } from './guests.js';

test('scripted input only accepts unambiguous party sizes', () => {
  for (const input of ['0', '-1', '7 pm', 'order 5', '4 or 5', 'book for 2', '5 tomorrow']) {
    assert.equal(partySize(input), null);
  }
  assert.equal(partySize('4名'), 4);
});

for (const [question, times] of [
  ['A table for four tonight?', ['7 pm', '8 pm']],
  ['5 guests', ['8 pm']],
  ['8', []],
]) {
  test(question, async () => {
    const trace = await run(partySize(question), question);
    assert.deepEqual(trace.result, times);
    assert.deepEqual(trace.call.structuredContent.result, times);
    assert.equal(trace.model[0].name, 'tables');
    assert.equal(trace.list.tools[0].name, 'tables');
    assert.equal(trace.reviews[0].state.question, question);
    assert.ok(trace.answer.includes(times.length ? times.join(' or ') : 'No tables'));
  });
}
