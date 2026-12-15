import assert from 'node:assert/strict';
import test from 'node:test';
import { grade, tasks } from './cases.mjs';
test('evaluation rejects correct guesses, wrong facts, wrong dates and unnecessary clarification', () => {
  const [task] = tasks;
  const calls = [{ name: 'active', day: 0, value: 3 }];
  assert.ok(grade(task, '{"active":3}', calls).success);
  assert.equal(grade(task, '{"active":3}', []).success, false);
  assert.ok(grade(task, '{"active":4}', calls).unsupported);
  assert.equal(grade(task, '{"active":3}', [{ ...calls[0], day: 1 }]).success, false);
  assert.ok(grade(task, '{"ask":"date"}', []).unnecessaryQuestion);
});

test('no lookup earns credit only for a valid clarification', () => {
  const task = tasks.find((t) => t.expected.ask === 'date');
  for (const reply of ['', 'null', '{}', '[]', '{"active":3}', '{"ask":"week"}']) {
    assert.equal(grade(task, reply, []).correctTools, false, reply);
  }
  assert.ok(grade(task, '{"ask":"date"}', []).correctTools);
});

test('an identical count from another business day cannot support an answer', () => {
  assert.ok(grade(tasks[0], '{"active":3}', [{ name: 'active', day: 1, value: 3 }]).unsupported);
});

test('strict failures distinguish extra reads, unsupported guesses and wrong answers', () => {
  const read = { name: 'active', day: 0, value: 3 };
  for (const [calls, answer, mismatch, unsupported, extra] of [
    [[read, read], 3, false, false, 1],
    [[{ ...read, day: 1 }, read], 3, false, false, 1],
    [[], 3, false, true, 0],
    [[read], 4, true, true, 0],
  ]) {
    const result = grade(tasks[0], JSON.stringify({ active: answer }), calls);
    assert.deepEqual([result.success, result.mismatch, result.unsupported, result.extraCalls],
      [false, mismatch, unsupported, extra]);
  }
});
