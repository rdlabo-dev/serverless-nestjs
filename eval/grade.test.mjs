import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { MockLanguageModelV3 } from 'ai/test';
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
    const model = new MockLanguageModelV3({
      modelId: 'local',
      async doGenerate() {
        const ask = ++attempts === 1 ? answer : 'week';
        return {
          content: [{ type: 'text', text: JSON.stringify({ ask }) }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          warnings: [],
        };
      },
    });
    const provider = {
      models: { routine: model, reasoning: model, advanced: model },
      async jev({ questions }) {
        const choice = choice => ({ type: 'choice', choice, confidence: 1 });
        const answers = questions.difficulty
          ? { difficulty: choice('routine') }
          : { review: choice(verdicts[reviews++]) };
        return { tokens: 1, answers };
      },
    };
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
