// Capture the same proposal before dispatch. Only the reviewer is live.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { replay } from '../replay.mjs';
import { catalog, extraCases, summaries } from './review-context.mjs';
import { fixture } from './dependencies.mjs';
import { reviewQuestion } from '../../sdk/typescript/core/dist/loop/repair.js';
import { aiSdkDecisions } from '../../sdk/typescript/core/dist/providers/ai-sdk/decisions.js';

const groups = { name: 'listGroups', args: {} };
const stores = { name: 'listStores', args: { groupId: 'G73' } };
const cases = [
  [groups, true, []],
  [stores, true, [groups]],
  [{ name: 'listStaff', args: { storeId: 'S26' } }, false, [groups, stores]],
  [{ name: 'listSales', args: { storeId: 'S26' } }, false, [groups, stores]],
  [{ name: 'getBottle', args: { bottleId: 'B99' } }, false, [groups, stores]],
  [groups, false, [], '店舗やグループの一覧は取得せず、ボトルID B52の価格だけ教えて。'],
];
export const instruction =
  'Accept relevant intermediate reads that obtain information necessary to fulfill the user’s request, even when they cannot directly answer it. Check proposed arguments against the request and evidence.';

export async function proposals(size) {
  const rows = [];
  for (const [call, expected, prior, question = '月丘の価格を教えて。', scenario, ephemeral] of size
    ? [...cases, ...extraCases(groups)]
    : cases) {
    const steps = [...prior, call];
    const calls = [];
    const tools = size ? catalog(calls, scenario, size) : fixture(calls, false);
    let captured, names;
    const provider = replay({
      next(input) {
        if (steps.length === 1) names = input.tools.map(t => t.name);
        return steps.shift() ?? { text: 'Stop' };
      },
      review(_, input) {
        if (!steps.length && !captured) captured = structuredClone(input.state);
        return captured ? 'blocked' : 'accept';
      },
    });
    const agent = createAgent({ model: aiSdk(provider), tools });
    await agent.run(question, { ephemeral });
    assert.deepEqual(calls, prior);
    if (call.text) assert.ok(JSON.stringify(captured.proposal).includes(call.text));
    else {
      const [{ name, args }] = captured.proposal.calls;
      assert.deepEqual({ name, args }, call);
    }
    const { tools: signatures, ...state } = captured;
    const info = size && summaries(tools, names);
    if (size) {
      assert.equal(info.E.length, size);
    }
    for (const variant of size ? 'BDEF' : 'AB') {
      const review = call.text ? reviewQuestion('answer') : reviewQuestion('operation', true);
      if (!call.text && variant !== 'A') review.criteria.accept += ' ' + instruction;
      const evidence = info?.[variant] ? { ...state, tools: info[variant] } : state;
      const input = { questions: { review }, state: evidence };
      assert.doesNotMatch(JSON.stringify(input), /privateDirectory|confidential/);
      const name = scenario ?? (call.name === 'listGroups' && !expected ? 'excluded' : call.name);
      rows.push({ variant, name, expected, input });
    }
  }
  return rows;
}

export async function judge(model, row) {
  const start = performance.now();
  const result = await aiSdkDecisions(model)(row.input);
  const choice = result.answers?.review?.choice;
  if (!choice) return { choice: null, correct: false, ms: Math.round(performance.now() - start) };
  return {
    choice,
    correct: (choice === 'accept') === row.expected,
    ms: Math.round(performance.now() - start),
  };
}

export async function runReviews(rows, args, suite = 'wine') {
  if (!args.length) {
    console.log(JSON.stringify(rows));
  } else {
    const [flag, path] = args;
    if (flag !== '--live' || !path || args.length !== 2) throw Error('Expected --live <metered adapter path>');
    const adapter = await import(pathToFileURL(path).href);
    for (const { variant, name, expected, input } of rows) {
      const session = await adapter.connect({ suite, id: variant + '-' + name, channel: 'sdk' });
      try {
        const provider = session.connection.provider;
        const routine = provider.models.routine;
        const model = provider.model ? provider.model(routine) : routine;
        const result = await judge(model, { input, expected });
        const usage = await session.settle();
        console.log(JSON.stringify({ variant, name, expected, ...result, usage }));
        if (usage?.failure) throw Error('Metering failed. Stopping the evaluation.');
        if (!result.choice) process.exitCode = 1;
      } finally {
        await session.close();
      }
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const size = args[0] === '--context' ? Number(args.splice(0, 2)[1]) : undefined;
  if (size !== undefined && ![8, 30, 100].includes(size)) throw Error('Expected 8, 30 or 100');
  const rows = await proposals(size);
  await runReviews(rows, args);
}
