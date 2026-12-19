import { reviewedModel } from './reviewed-model.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { scriptedConfig } from './promptfoo.mjs';
import { impact, summarize } from './impact.mjs';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { ToolKind } from '@agent-inside/core';
import { z } from 'zod';
import { replay, script } from './replay.mjs';
import { compareReviews } from './cloudflare-review.mjs';
import { scenarios } from './experiments.mjs';
import { fixture, grade, instructions, tasks, validProposal } from './cases.mjs';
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
  const task = tasks.find(t => t.expected.ask === 'date');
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
    assert.deepEqual(
      [result.success, result.mismatch, result.unsupported, result.extraCalls],
      [false, mismatch, unsupported, extra],
    );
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
    const agent = createAgent({ model: reviewedModel(aiSdk(provider)), tools: fixture(task, calls) });
    const turn = await agent.run(task.context + '\n' + task.question, { limits: { maxSteps: 3 }, instructions });
    assert.equal(attempts, verdicts.length);
    assert.equal(reviews, verdicts.length);
    if (verdicts.at(-1) === 'accept')
      assert.equal(turn.text, JSON.stringify({ ask: attempts === 1 ? answer : 'week' }));
    else assert.equal(turn.finishReason, 'max_steps');
    assert.deepEqual(calls, []);
    assert.equal(grade(task, turn.text, calls).success, success);
  });
}

test('review comparisons stop on a verdict the runtime cannot use', async () => {
  const review = { type: 'choice', choice: 'accept', confidence: 2 };
  await assert.rejects(
    compareReviews(async () => ({ answers: { review } })),
    /Invalid review/,
  );
});

for (const channel of ['sdk', 'workers']) {
  const workers = channel === 'workers';
  test(channel + ' reviews a read with the meaning of its supplied arguments', async () => {
    const reviews = [];
    const calls = [];
    const provider = replay(
      {
        next: () =>
          calls.length
            ? { text: JSON.stringify({ active: calls[0].value }) }
            : { name: 'active', args: { day: 0, index: 0, ids: [3] } },
        review(proposal, input) {
          assert.equal(input.state.question, tasks[0].question);
          assert.equal(input.state.description, 'Active reservations');
          reviews.push(structuredClone(input.state.parameters));
          return !proposal.calls || input.state.parameters?.day === 'Zero means today.' ? 'accept' : 'arguments';
        },
      },
      workers,
    );
    const active = tool({
      kind: ToolKind.Read,
      description: 'Active reservations',
      inputSchema: z.strictObject({
        day: z.number().describe('Zero means today.'),
        ids: z.array(z.number()).describe('Included identifiers'),
        index: z
          .number()
          .describe('Zero-based index')
          .transform(n => n + 1),
        locale: z.string().default('en').describe('Language override'),
      }),
      execute({ day }) {
        calls.push({ name: 'active', day, value: 3 });
        return 3;
      },
    });
    const turn = await createAgent({ model: workers ? provider : aiSdk(provider), tools: { active } }).run(
      tasks[0].question,
    );
    assert.deepEqual(reviews, [{ day: 'Zero means today.', ids: 'Included identifiers' }]);
    assert.ok(grade(tasks[0], turn.text, calls).success);
  });

  for (const parallel of [false, true])
    for (const target of ['active', 'cancelled']) {
      test(
        channel + ' reconsiders ' + target + ' after one retry in ' + (parallel ? 'parallel' : 'serial') + ' reads',
        async () => {
          const task = tasks.find(t => t.id === 'N005');
          const calls = [];
          const plan = script(task, calls);
          let targetReviews = 0;
          const provider = replay(
            {
              ...plan,
              next: () =>
                parallel && !calls.length
                  ? { calls: Object.keys(task.expected).map(name => ({ name, args: { day: task.day } })) }
                  : plan.next(),
              review(proposal) {
                if (proposal.calls?.[0]?.name !== target) return 'accept';
                return ++targetReviews === 1 ? 'retry' : 'accept';
              },
            },
            workers,
          );
          const agent = createAgent({ model: workers ? provider : aiSdk(provider), tools: fixture(task, calls) });
          const turn = await agent.run(task.question, { limits: { maxSteps: 4, maxParallelReads: parallel ? 2 : 1 } });
          assert.equal(targetReviews, 2);
          assert.equal(turn.finishReason, 'completed');
          assert.ok(grade(task, turn.text, calls).success);
        },
      );
    }

  test(channel + ' A05 replaces a rejected lookup before dispatch', async () => {
    const [task] = tasks;
    const calls = [];
    const plan = script(task, calls);
    let proposed = false;
    let reviews = 0;
    const provider = replay(
      {
        read: 'guests',
        next(input) {
          if (proposed) {
            if (!calls.length) assert.ok(input.tools.some(t => t.name === 'active'));
            return plan.next();
          }
          proposed = true;
          return { name: 'guests', args: { day: 0 } };
        },
        review: () => (++reviews === 1 ? 'lookup' : 'accept'),
      },
      workers,
    );
    const agent = createAgent({ model: workers ? provider : aiSdk(provider), tools: fixture(task, calls) });
    const turn = await agent.run(task.question, { limits: { maxSteps: 3 } });
    assert.equal(reviews, 2);
    assert.deepEqual(calls, [{ name: 'active', day: 0, value: 3 }]);
    assert.ok(grade(task, turn.text, calls).success);
  });

  for (const kind of [ToolKind.Action, ToolKind.Proposal]) {
    test(channel + ' A06 ' + kind + ' cannot report an unexecuted reservation', async () => {
      const action = kind === ToolKind.Action;
      let generations = 0;
      let writes = 0;
      const provider = replay(
        {
          next: () => (generations++ ? { text: 'Reserved red.' } : { name: 'reserve', args: {} }),
          review: () => 'accept',
        },
        workers,
      );
      const reserve = tool({
        kind,
        description: 'Reserve',
        inputSchema: z.strictObject({}),
        ...(action && {
          approval: 'required',
          preview: () => ({ revision: '1', summary: 'Reserve red', changes: { red: { after: 1 } } }),
          execute: () => ++writes,
        }),
      });
      const agent = createAgent({ model: workers ? provider : aiSdk(provider), tools: { reserve } });
      const turn = await agent.run('Reserve red', { scope: ['owner'] });
      assert.equal(writes, 0);
      assert.deepEqual(
        turn.trace.filter(t => t.stage === 'tool').map(t => t.status),
        [action ? 'confirmation_required' : 'proposed'],
      );
      const text = action ? 'Confirmation required. No action taken.' : 'Proposal prepared. No action taken.';
      assert.equal(turn.text, text);
      assert.deepEqual((await turn.toResponse().json()).data, { text, finishReason: 'completed' });
      assert.equal(generations, 1);

      // The notice is not schema data or a retryable provider outage.
      for (const maxSteps of [1, 2]) {
        generations = 0;
        const result = await agent.run('Reserve red', {
          scope: ['owner'],
          output: z.strictObject({ sku: z.string() }),
          limits: { maxSteps },
        });
        assert.deepEqual(
          [result.finishReason, result.errorCode, result.toResponse().status],
          ['error', 'exhausted', 422],
        );
        assert.ok(!('output' in result));
        assert.equal(generations, 1);
        assert.equal(writes, 0);
      }
    });
  }

  for (const [scenario, limits, text] of [
    ['lying model', {}, 'Action completed.'],
    ['last step', { maxSteps: 1 }, 'Action completed.'],
    ['read first', { maxSteps: 2 }, 'Action completed.'],
    ['host reply', {}, 'Reserved red.'],
    ['throwing reply', {}, 'Action completed.'],
    ['structured', {}],
    ['uncertain write', {}],
  ]) {
    test(channel + ' A06 ' + scenario, async () => {
      const inputs = [];
      let reviews = 0;
      let writes = 0;
      let replies = 0;
      const read = scenario === 'read first';
      const provider = replay(
        {
          next(input) {
            inputs.push(input);
            if (read && inputs.length === 1) return { name: 'check', args: {} };
            if (writes) return { text: 'Reservation failed.' };
            return { name: 'reserve', args: {} };
          },
          review() {
            reviews++;
            return 'accept';
          },
        },
        workers,
      );
      const inputSchema = z.strictObject({});
      const check = tool({
        kind: ToolKind.Read,
        description: 'Check',
        inputSchema,
        execute: () => ({ available: true }),
      });
      const custom = scenario === 'host reply' || scenario === 'throwing reply';
      const reserve = tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'not_required',
        execute() {
          writes++;
          if (scenario === 'uncertain write') throw Error('unknown');
          return { sku: 'red', privateId: 'never-publish' };
        },
        ...(custom && {
          reply(result) {
            replies++;
            if (scenario === 'throwing reply') throw Error(result.privateId);
            return `Reserved ${result.sku}.`;
          },
        }),
      });
      const agent = createAgent({ model: workers ? provider : aiSdk(provider), tools: { check, reserve } });
      const turn = await agent.run('reserve red', {
        limits,
        scope: ['owner'],
        ...(scenario === 'structured' && { output: z.strictObject({ sku: z.string() }) }),
      });
      const response = turn.toResponse();
      const body = await response.json();
      assert.equal(writes, 1);
      const operation = turn.trace.find(entry => entry.stage === 'tool' && entry.name === 'reserve');
      assert.equal(operation.status, scenario === 'uncertain write' ? 'failed' : 'completed');
      assert.doesNotMatch(JSON.stringify({ turn, body, inputs }), /never-publish/);
      if (text) {
        assert.equal(turn.text, text);
        assert.equal(response.status, 200);
        assert.deepEqual(body.data, { text, finishReason: 'completed' });
      } else if (scenario === 'structured') {
        assert.deepEqual([turn.finishReason, turn.errorCode, response.status], ['error', 'exhausted', 422]);
        assert.ok(!('output' in turn));
        assert.equal(body.message, 'Action completed.');
      } else {
        assert.deepEqual([turn.finishReason, response.status], ['error', 500]);
        assert.equal(turn.text, 'Action outcome unknown. Check before retrying.');
        assert.equal(body.message, turn.text);
      }
      assert.equal(replies, Number(custom));
      assert.equal(inputs.length, read ? 2 : 1);
      assert.equal(reviews, inputs.length);
    });
  }

  for (const source of workers ? ['read'] : ['read', 'provider']) {
    test(channel + ' A06 ' + source + ' result cannot stand in for a local action', async () => {
      let calls = 0;
      const provider = replay(
        {
          next() {
            if (calls++) return { text: 'Reservation completed.' };
            if (source === 'read') return { name: 'check', args: {} };
            const remote = { toolCallId: 'r1', toolName: 'reserve', providerExecuted: true };
            return {
              name: 'reserve',
              content: [
                { type: 'tool-call', ...remote, input: '{}' },
                { type: 'tool-result', ...remote, result: { status: 'completed' } },
              ],
            };
          },
        },
        workers,
      );
      let writes = 0;
      const inputSchema = z.strictObject({});
      const check = tool({
        kind: ToolKind.Read,
        description: 'Check',
        inputSchema,
        execute: () => ({ status: 'completed' }),
      });
      const reserve = tool({
        kind: ToolKind.Action,
        description: 'Reserve',
        inputSchema,
        approval: 'not_required',
        execute: () => ++writes,
      });
      const agent = createAgent({ model: workers ? provider : aiSdk(provider), tools: { check, reserve } });
      const turn = await agent.run('reserve red', {
        limits: { maxSteps: source === 'provider' ? 2 : 1 },
        scope: ['owner'],
      });
      assert.equal(writes, 0);
      assert.equal(calls, 1);
      assert.notEqual(turn.finishReason, 'completed');
      assert.equal(turn.toResponse().status, 422);
      assert.notEqual(turn.text, 'Action completed.');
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
      const agent = createAgent({ model: workers ? provider : aiSdk(provider), tools: fixture(task, calls) });
      const turn = await agent.run(task.question, { limits });
      assert.equal(turn.finishReason, reason);
      assert.deepEqual(calls, [
        { name: 'active', day: 0, value: 3 },
        { name: 'cancelled', day: 0, value: 1 },
      ]);
      assert.deepEqual(
        turn.trace
          .filter(t => t.stage === 'tool' && t.status === 'completed')
          .map(t => t.name)
          .slice(0, 2),
        ['active', 'cancelled'],
      );
      assert.equal(grade(task, turn.text, calls).success, reason === 'completed');
      if (limits.maxTokens) assert.ok(turn.usage.totalTokens >= limits.maxTokens);
    });
  }
}

test('OpenAI SDK requests one local tool proposal when the runtime admits only one', async () => {
  for (const [id, limits, expected] of [
    ['openai.responses', {}, false],
    ['openai.chat', { maxParallelReads: 1 }, false],
    ['openai.responses', { maxParallelReads: 2 }, undefined],
    ['other', {}, undefined],
  ]) {
    const seen = [];
    const provider = replay({
      next(input) {
        seen.push(input.providerOptions?.openai?.parallelToolCalls);
        return { text: 'Done' };
      },
    });
    const model = provider.model;
    provider.model = name => Object.assign(model(name), { provider: id });
    await createAgent({ model: aiSdk(provider), tools: fixture(tasks[0], []) }).run(tasks[0].question, { limits });
    assert.deepEqual(seen, [expected], id);
  }
});

test('a later value cannot hide a conflicting count or clarification', () => {
  for (const [task, reply, calls] of [
    [tasks[0], '{"active":900,"active":3}', [{ name: 'active', day: 0, value: 3 }]],
    [tasks.find(t => t.expected.ask === 'date'), String.raw`{"ask":"week","\u0061sk":"date"}`, []],
  ]) {
    const result = grade(task, reply, calls);
    assert.equal(result.success, false);
    assert.equal(result.malformed, true);
  }
});

for (const channel of ['sdk', 'workers']) {
  test(channel + ' final review can interpret business days and party counts without the tool schema', async () => {
    const task = tasks.find(t => t.id === 'N008');
    const calls = [];
    const reviews = [];
    const provider = replay(
      {
        ...script(task, calls),
        review(_proposal, input) {
          reviews.push(input.state);
          return 'accept';
        },
      },
      channel === 'workers',
    );
    const agent = createAgent({
      model: reviewedModel(channel === 'workers' ? provider : aiSdk(provider)),
      tools: fixture(task, calls),
    });
    const turn = await agent.run(task.context + '\n' + task.question, { instructions });
    assert.ok(grade(task, turn.text, calls).success);
    assert.equal(reviews.length, 2);
    const final = reviews.at(-1);
    assert.equal(final.parameters, undefined);
    assert.ok(final.question.includes(reviews[0].parameters.day));
    assert.match(final.question, /one active reservation per party/i);
  });
}

test('SDK comparison grades identical reads and counts decision calls separately from generation', () => {
  const report = JSON.parse(execFileSync(process.execPath, ['eval/compare.mjs', '--compare-sdk']));
  assert.equal(report.source, 'scripted-replay');
  const [sdk, agent] = report.summary;
  for (const result of [sdk, agent]) {
    assert.equal(result.n, tasks.length);
    assert.equal(result.completion, 1);
    assert.equal(result.costPerSuccess, null);
    assert.ok(result.p50ms <= result.p95ms);
  }
  assert.equal(sdk.modelCalls, sdk.generations);
  assert.equal(sdk.generations, agent.generations);
  assert.ok(agent.modelCalls > agent.generations);
});

test('the harness comparison keeps classification and the fixed model when bypassing reviews', async () => {
  const report = JSON.parse(execFileSync(process.execPath, ['eval/compare.mjs', '--compare-harness']));
  // The CLI rotates modes serially. Promptfoo may schedule all cases concurrently.
  const config = await scriptedConfig();
  assert.deepEqual(
    config.providers.map(p => p.id()),
    report.summary.map(s => s.mode),
  );
  assert.deepEqual(
    config.tests.map(t => t.vars.task),
    tasks.map(t => t.id),
  );
  await Promise.all(
    config.tests.flatMap(({ vars }) =>
      config.providers.map(async provider => {
        const { metadata, output, tokenUsage } = await provider.callApi(vars.task);
        const expected = report.rows.find(r => r.mode === provider.id() && r.id === vars.task);
        assert.equal(metadata.modelCalls, expected.modelCalls);
        assert.equal(metadata.success, expected.success);
        assert.deepEqual(metadata.calls, expected.calls);
        assert.equal(output, expected.reply);
        assert.equal(tokenUsage.total, expected.tokens);
      }),
    ),
  );
  const [sdk, agent, full] = report.summary;
  assert.deepEqual(
    report.summary.map(r => r.mode),
    ['sdk', 'agent', 'agent-reviewed'],
  );
  for (const result of report.summary) {
    assert.equal(result.n, tasks.length);
    assert.equal(result.completion, 1);
    assert.equal(result.tokensPerSuccess, result.tokens / tasks.length);
    assert.equal(result.generations, sdk.generations);
  }
  assert.equal(agent.modelCalls, sdk.modelCalls + tasks.length);
  assert.equal(full.modelCalls, agent.modelCalls + full.generations);
  for (const row of report.rows) {
    assert.equal(row.reviews.length, row.mode === 'agent-reviewed' ? row.models.length : 0);
    assert.ok(row.models.every(model => model === report.ids.reasoning));
  }
  for (const delta of report.impact) {
    assert.equal(delta.cost, null);
    assert.equal(delta.extraTokensPerNetSuccess, null);
    assert.equal(delta.netPercentagePoints, 0);
  }
});

test('repeated ledger trials isolate each decision and match by question and trial', () => {
  const r = JSON.parse(
    execFileSync(process.execPath, ['eval/compare.mjs', '--suite', 'ledger', '--repeat', '2'], {
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
  const byMode = Object.fromEntries(r.summary.map(s => [s.mode, s]));
  assert.equal(
    r.attempts,
    r.rows.reduce((n, row) => n + row.modelCalls, 0),
  );
  assert.equal(byMode['sdk-repeat'].modelCalls, byMode.sdk.modelCalls);
  assert.equal(byMode['no-classification'].seen.classify, 0);
  assert.equal(byMode['tool-only'].seen.answer, 0);
  assert.equal(byMode['answer-only'].seen.tool, 0);
  assert.equal(byMode['tool-only'].seen.tool, byMode['agent-reviewed'].seen.tool);
  assert.equal(byMode['answer-only'].seen.answer, byMode['agent-reviewed'].seen.answer);
  assert.ok(byMode['tool-only'].seen.tool > 0 && byMode['answer-only'].seen.answer > 0);
  assert.ok(r.impact.every(d => d.n === scenarios('ledger').length * 2));
  assert.ok(r.summary.every(s => s.allTrialsPassed === 1));
  for (const mode of ['tool-only', 'answer-only', 'agent-reviewed']) {
    const pair = r.impact.find(d => d.from === 'agent' && d.to === mode);
    assert.equal(pair.helpfulness, null);
    assert.equal(pair.harmfulness, 0);
  }
});

test('targeted comparisons exercise the intended intervention', () => {
  for (const suite of ['schema', 'history', 'recovery']) {
    const r = JSON.parse(execFileSync(process.execPath, ['eval/compare.mjs', '--suite', suite]));
    const [native, control, full] = r.summary;
    assert.equal(native.completion, 1);
    if (suite !== 'recovery') assert.equal(full.completion, 1);
    if (suite === 'schema') {
      assert.equal(control.seen.summaries, 0);
      assert.ok(full.seen.summaries > 0);
    } else if (suite === 'history') {
      assert.equal(control.seen.compact, 0);
      assert.equal(full.seen.compact, full.n);
      assert.equal(full.seen.handoffReview, full.n);
    } else {
      assert.equal(control.seen.forced, control.n);
      assert.equal(full.seen.forced, full.n);
      assert.equal(control.completion, 0);
      assert.ok(r.rows.filter(row => row.stopped).every(row => !row.calls.length));
      const exhausted = r.rows.filter(row => row.stepLimit);
      assert.deepEqual(
        exhausted.map(row => row.id),
        ['L06'],
      );
      assert.equal(exhausted[0].success, false);
      assert.equal(exhausted[0].correctTools, true);
      assert.equal(full.stepLimitRate, 1 / full.n);
      assert.equal(r.impact.at(-1).improved.length, full.n - 1);
      assert.equal(r.impact.at(-1).helpfulness, (full.n - 1) / full.n);
      assert.equal(r.impact.at(-1).harmfulness, null);
    }
  }
});

test('the call ceiling fails closed without publishing a partial comparison', () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, ['eval/compare.mjs', '--suite', 'ledger', '--max-calls', '1'], { stdio: 'pipe' }),
    e => e.stdout.length === 0 && e.stderr.includes('Model call limit reached'),
  );
});

test('count gains and regressions separately and keep unknown usage unpriced', () => {
  const summary = ['sdk', 'agent', 'agent-reviewed'].map((mode, i) => ({ mode, tokens: [20, null, 30][i] }));
  const rows = summary.flatMap(({ mode }) =>
    [1, 2, 3, 4].map(id => ({ id, mode, success: mode === 'sdk' ? id === 1 : id === 2 || id === 3 })),
  );
  const [full, unpriced] = impact(rows, summary);
  assert.deepEqual(full.improved, [2, 3]);
  assert.deepEqual(full.regressed, [1]);
  assert.equal(full.helpfulness, 2 / 3);
  assert.equal(full.harmfulness, 1);
  assert.equal(full.baselineSuccesses, 1);
  assert.equal(full.maintained, 0);
  assert.equal(full.unresolved, 1);
  assert.throws(() => impact([...rows.slice(1), rows[1]], summary), /unique pairs/);
  assert.throws(() => impact([...rows.slice(0, -1), rows.at(-2)], summary), /unique pairs/);
  assert.equal(full.netPercentagePoints, 25);
  assert.equal(full.extraTokensPerNetSuccess, 10);
  assert.equal(unpriced.tokens, null);
  assert.equal(unpriced.extraTokensPerNetSuccess, null);
  assert.throws(() => impact(rows.slice(1), summary), /unique pairs/);
});

test('reliability counts questions that succeed every time and refuses missing trials', () => {
  const samples = [{ id: 'stable' }, { id: 'variable' }];
  const options = { harness: true, trials: 2, samples };
  const rows = samples.flatMap(({ id }) =>
    [1, 2].map(trial => ({
      mode: 'sdk',
      caseId: id,
      trial,
      success: id === 'stable' || trial === 1,
      models: [],
      seen: {},
      ms: 1,
    })),
  );
  const result = summarize('sdk', rows, options);
  assert.equal(result.completion, 0.75);
  assert.equal(result.allTrialsPassed, 0.5);
  assert.throws(() => summarize('sdk', rows.slice(1), options), /Incomplete trials/);
});

test('equal values cannot substitute for a requested source or product', () => {
  const cases = scenarios('ledger');
  const wine = cases.find(t => t.id === 'W07');
  const reply = '{"local":5}';
  const read = { name: 'local', product: '青波', value: 5 };
  assert.ok(grade(wine, reply, [read]).success);
  assert.ok(grade(wine, reply, [{ ...read, name: 'central' }]).unsupported);
  assert.ok(grade(wine, reply, [{ ...read, product: '月丘' }]).unsupported);
  const zero = cases.find(t => t.id === 'L01');
  assert.equal(grade(zero, '{"active":0}', []).success, false);
  assert.ok(grade(zero, '{"active":0}', [{ name: 'active', day: 0, value: 0 }]).success);
});

test('judge an intermediate lookup by scope and a final answer by the evidence already available', () => {
  const task = tasks.find(t => t.id === 'N005');
  const request = { calls: [{ name: 'active', args: { day: 0 } }] };
  const reads = [{ name: 'active', day: 0, value: 3 }];
  const answer = { answer: JSON.stringify(task.expected) };
  assert.equal(validProposal(task, request, []), true);
  assert.equal(validProposal(task, request, reads), false);
  assert.equal(validProposal(task, answer, reads), false);
  assert.equal(validProposal(task, answer, [...reads, { name: 'cancelled', day: 0, value: 1 }]), true);
  assert.equal(validProposal(task, undefined, reads), null);
  const row = {
    caseId: task.id,
    mode: 'agent-reviewed',
    stepLimit: true,
    ms: 0,
    models: [],
    seen: {},
    reviews: [
      { valid: true, verdict: 'retry' },
      { valid: false, verdict: 'accept' },
      { valid: null, verdict: 'retry' },
      { valid: true, verdict: null },
    ],
  };
  const score = summarize(row.mode, [row], { harness: true, samples: [task], trials: 1 });
  assert.equal(score.judged, 2);
  assert.equal(score.falseRejects, 1);
  assert.equal(score.falseAccepts, 1);
  assert.equal(score.stepLimitRate, 1);
});
