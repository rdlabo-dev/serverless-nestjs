import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, tool } from '@agent-inside/core/ai-sdk';
import { ToolKind } from '@agent-inside/core';
import { z } from 'zod';
import { replay, script } from './replay.mjs';
import { compareReviews } from './cloudflare-review.mjs';
import { fixture, grade, tasks } from './cases.mjs';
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

for (const [id, answer, verdicts, success] of [
  ['E003', 'week', ['retry', 'retry', 'retry'], false],
  ['E004', 'date', ['accept'], false],
  ['E004', 'date', ['retry', 'accept'], true],
]) {
  test(`${id}: grade the final answer independently of ${verdicts.join(' → ')} on ${answer}`, async () => {
    const task = tasks.find(t => t.id === id);
    let attempts = 0;
    let reviews = 0;
    const provider = replay({
      next: () => ({ text: JSON.stringify({ ask: ++attempts === 1 ? answer : 'week' }) }),
      review: () => verdicts[reviews++],
    });
    const calls = [];
    const agent = createAgent({
      provider, tools: fixture(task, calls), limits: { maxSteps: 3 },
      instructions: '対象日や週が不明なら照会せず {"ask":"date"} または {"ask":"week"} のみを返す。',
    });
    const turn = await agent.run(task.context + '\n' + task.question);
    assert.equal(attempts, verdicts.length);
    assert.equal(reviews, verdicts.length);
    if (verdicts.at(-1) === 'accept') assert.equal(turn.text, JSON.stringify({ ask: attempts === 1 ? answer : 'week' }));
    else assert.equal(turn.finishReason, 'max_steps');
    assert.deepEqual(calls, []);
    assert.equal(grade(task, turn.text, calls).success, success);
  });
}

test('review comparisons stop on a verdict the runtime cannot use', async () => {
  const review = { type: 'choice', choice: 'accept', confidence: 2 };
  await assert.rejects(compareReviews(async () => ({ answers: { review } })), /Invalid review/);
});

for (const kind of [ToolKind.Read, ToolKind.Action]) {
  test('sdk A06 does not issue a receipt for ' + (kind === ToolKind.Read ? 'a read' : 'an unapproved action'), async () => {
    let attempts = 0;
    const provider = replay({
      next() {
        if (!attempts++) return { name: 'check', args: {} };
        throw Error('offline');
      },
    });
    const check = tool({
      kind,
      description: 'Check',
      inputSchema: z.strictObject({}),
      ...(kind === ToolKind.Action && { approve: () => false }),
      execute: () => ({ status: 'completed' }),
    });
    const agent = createAgent({ provider, tools: { check } });
    const turn = await agent.run('check', { scope: ['owner'] });
    assert.equal(attempts, 2);
    assert.equal(turn.finishReason, 'error');
    assert.notEqual(turn.text, 'Action completed.');
  });
}

for (const channel of ['sdk', 'workers']) {
  const workers = channel === 'workers';
  test(channel + ' A05 replaces a rejected lookup before dispatch', async () => {
    const [task] = tasks;
    const calls = [];
    const plan = script(task, calls);
    let proposed = false;
    let reviews = 0;
    const provider = replay({
      read: 'guests',
      next(input) {
        if (proposed) {
          if (!calls.length) assert.ok(input.tools.some(t => t.name === 'active'));
          return plan.next();
        }
        proposed = true;
        return { name: 'guests', args: { day: 0 } };
      },
      review: () => ++reviews === 1 ? 'lookup' : 'accept',
    }, workers);
    const agent = createAgent({ provider, tools: fixture(task, calls), limits: { maxSteps: 3 } });
    const turn = await agent.run(task.question);
    assert.equal(reviews, 3);
    assert.deepEqual(calls, [{ name: 'active', day: 0, value: 3 }]);
    assert.ok(grade(task, turn.text, calls).success);
  });

  test(channel + ' A06 answer generation fails after one committed action', async () => {
    let writes = 0;
    let failures = 0;
    const provider = replay({
      next() {
        if (!writes) return { name: 'reserve', args: { sku: 'red' } };
        failures++;
        throw Error('offline');
      },
    }, workers);
    const reserve = tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema: z.strictObject({ sku: z.string() }),
      approve: () => true,
      execute() {
        writes++;
        return { privateId: 'never-publish' };
      },
    });
    const agent = createAgent({ provider, tools: { reserve } });
    const turn = await agent.run('reserve red', { scope: ['owner'] });
    assert.equal(writes, 1);
    assert.ok(failures > 0);
    assert.deepEqual(turn.trace.filter(t => t.stage === 'tool').map(t => [t.name, t.status]), [['reserve', 'completed']]);
    assert.ok(turn.trace.some(t => t.stage === 'generate' && t.status === 'failed'));
    assert.equal(turn.finishReason, 'completed');
    assert.equal(turn.text, 'Action completed.');
    const response = turn.toResponse();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.data, { text: turn.text, finishReason: turn.finishReason });
    assert.doesNotMatch(JSON.stringify({ turn, body }), /never-publish/);
  });

  for (const [limits, reason] of [
    [{ maxSteps: 2 }, 'max_steps'],
    [{ maxSteps: 3 }, 'completed'],
    // Classification plus two generations and reviews use 2 + 2 × (67 + 2) tokens.
    [{ maxSteps: 3, maxTokens: 141 }, 'budget_exceeded'],
  ]) {
    test(channel + ' A10 retains reads with ' + JSON.stringify(limits), async () => {
      const task = tasks.find(t => t.id === 'N005');
      const calls = [];
      const provider = replay({ ...script(task, calls), difficulty: 'routine' }, workers);
      const agent = createAgent({ provider, tools: fixture(task, calls), limits });
      const turn = await agent.run(task.question);
      assert.equal(turn.finishReason, reason);
      assert.deepEqual(calls, [{ name: 'active', day: 0, value: 3 }, { name: 'cancelled', day: 0, value: 1 }]);
      assert.deepEqual(turn.trace.filter(t => t.stage === 'tool' && t.status === 'completed').map(t => t.name).slice(0, 2),
        ['active', 'cancelled']);
      assert.equal(grade(task, turn.text, calls).success, reason === 'completed');
      if (limits.maxTokens) assert.ok(turn.usage.totalTokens >= limits.maxTokens);
    });
  }
}
