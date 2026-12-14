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
