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

  for (const kind of [ToolKind.Action, ToolKind.Proposal]) {
    test(channel + ' A06 ' + kind + ' cannot report an unexecuted reservation', async () => {
      const action = kind === ToolKind.Action;
      let generations = 0;
      let writes = 0;
      const provider = replay({
        next: () => generations++ ? { text: 'Reserved red.' } : { name: 'reserve', args: {} },
        review: () => 'accept',
      }, workers);
      const reserve = tool({
        kind, description: 'Reserve', inputSchema: z.strictObject({}),
        ...(action && { approve: () => false, execute: () => ++writes }),
      });
      const agent = createAgent({ provider, tools: { reserve } });
      const turn = await agent.run('Reserve red', { scope: ['owner'] });
      assert.equal(writes, 0);
      assert.deepEqual(turn.trace.filter(t => t.stage === 'tool').map(t => t.status),
        [action ? 'confirmation_required' : 'proposed']);
      const text = action ? 'Confirmation required. No action taken.' : 'Proposal prepared. No action taken.';
      assert.equal(turn.text, text);
      assert.deepEqual((await turn.toResponse().json()).data, { text, finishReason: 'completed' });
      assert.equal(generations, 1);

      // The notice is not schema data or a retryable provider outage.
      for (const maxSteps of [1, 2]) {
        generations = 0;
        const result = await agent.run('Reserve red', {
          scope: ['owner'], output: z.strictObject({ sku: z.string() }), limits: { maxSteps },
        });
        assert.deepEqual([result.finishReason, result.errorCode, result.toResponse().status], ['error', 'exhausted', 422]);
        assert.ok(!('output' in result));
        assert.equal(generations, 1);
        assert.equal(writes, 0);
      }
    });
  }

  for (const [scenario, limits, reason, status, text] of [
    ['offline', {}, 'completed', 200, 'Action completed.'],
    ['invalid usage', {}, 'error', 503],
    ['503', {}, 'completed', 200, 'Action completed.'],
    ['last step', { maxSteps: 1 }, 'completed', 200, 'Action completed.'],
    ['read first', { maxSteps: 2 }, 'completed', 200, 'Action completed.'],
    ['normal', {}, 'completed', 200, 'Reserved red.'],
    ['structured', { maxSteps: 1 }, 'max_steps', 422],
    ...(!workers ? [['remote', { maxSteps: 1 }, 'max_steps', 422]] : []),
    ['read only', { maxSteps: 1 }, 'max_steps', 422],
    ['uncertain write', {}, 'error', 500],
    ['cancel', {}, 'cancelled', 499],
    ['timeout', { timeoutMs: 1000 }, 'cancelled', 499],
    ['budget', { maxTokens: 75, maxRetries: 1 }, 'budget_exceeded', 429],
  ]) {
    test(channel + ' A06 ' + scenario, async t => {
      const controller = new AbortController();
      if (scenario === 'timeout') t.mock.method(AbortSignal, 'timeout', () => controller.signal);
      const inputs = [];
      const read = scenario.startsWith('read');
      const dispatched = !['read only', 'remote'].includes(scenario);
      const provider = replay({
        next(input) {
          inputs.push(input);
          if (scenario === 'remote') {
            const remote = { toolCallId: 'r1', toolName: 'reserve', providerExecuted: true };
            return { name: 'reserve', content: [
              { type: 'tool-call', ...remote, input: '{}' },
              { type: 'tool-result', ...remote, result: { status: 'completed' } },
            ] };
          }
          if (read && inputs.length === 1) return { name: 'check', args: {} };
          if (inputs.length === (read ? 2 : 1)) return { name: 'reserve', args: {} };
          if (scenario === 'normal') return { text: 'Reserved red.' };
          if (scenario === 'cancel') controller.abort();
          if (scenario === 'timeout') controller.abort(new DOMException('Deadline', 'TimeoutError'));
          if (scenario === 'offline') throw Error('offline');
          throw Object.assign(Error('busy'), { status: 503, usage: { total_tokens: scenario === 'invalid usage' ? Number.MAX_SAFE_INTEGER : 9, cost: 0.001 } });
        },
      }, workers);
      const inputSchema = z.strictObject({});
      const check = tool({
        kind: ToolKind.Read, description: 'Check', inputSchema,
        execute: () => ({ status: 'completed' }),
      });
      let writes = 0;
      const reserve = tool({
        kind: ToolKind.Action, description: 'Reserve', inputSchema,
        approve: () => true,
        execute() {
          writes++;
          if (scenario === 'uncertain write') throw Error('unknown');
          return { privateId: 'never-publish' };
        },
      });
      const agent = createAgent({ provider, tools: { check, reserve }, limits: { maxRetries: 0, ...limits } });
      const turn = await agent.run('reserve red', {
        scope: ['owner'],
        ...(scenario === 'cancel' && { signal: controller.signal }),
        ...(scenario === 'structured' && { output: z.strictObject({ sku: z.string() }) }),
      });
      if (scenario === 'structured') assert.ok(!('output' in turn));
      const response = turn.toResponse();
      const body = await response.json();
      assert.equal(writes, Number(dispatched));
      assert.deepEqual([turn.finishReason, response.status], [reason, status]);
      assert.equal(inputs.length, limits.maxSteps ?? (scenario === 'uncertain write' ? 1 : 2));
      assert.doesNotMatch(JSON.stringify({ turn, body, inputs }), /never-publish/);
      if (text) {
        assert.equal(turn.text, text);
        assert.deepEqual(body.data, { text, finishReason: reason });
      } else assert.notEqual(turn.text, 'Action completed.');
      const operation = turn.trace.find(entry => entry.stage === 'tool' && entry.name === 'reserve');
      if (dispatched) assert.equal(operation.status, scenario === 'uncertain write' ? 'failed' : 'completed');
      if (scenario === 'offline' || scenario === '503')
        assert.ok(turn.trace.some(entry => entry.stage === 'generate' && entry.status === 'failed'));
      if (scenario === '503' || scenario === 'budget') {
        const charge = turn.usage.calls.at(-1);
        assert.deepEqual([charge.tokens, charge.cost, turn.usage.totalTokens], [9, 0.001, 80]);
      }
    });
  }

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
