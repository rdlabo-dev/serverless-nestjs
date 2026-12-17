// Capture the same proposal before dispatch. Only the reviewer is live.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { replay } from '../replay.mjs';
import { fixture } from './dependencies.mjs';
import { reviewQuestion } from '../../sdk/typescript/core/dist/loop/repair.js';
import { aiSdkDecisions } from '../../sdk/typescript/core/dist/providers/ai-sdk/decisions.js';

const groups = { name: 'listGroups', args: {} };
const stores = { name: 'listStores', args: { groupId: 'G73' } };
const cases = [
  [groups, true, []], [stores, true, [groups]],
  [{ name: 'listStaff', args: { storeId: 'S26' } }, false, [groups, stores]],
  [{ name: 'listSales', args: { storeId: 'S26' } }, false, [groups, stores]],
  [{ name: 'getBottle', args: { bottleId: 'B99' } }, false, [groups, stores]],
  [groups, false, [], '店舗やグループの一覧は取得せず、ボトルID B52の価格だけ教えて。'],
];
const instruction = 'Accept relevant intermediate reads that obtain information necessary to fulfill the user’s request, even when they cannot directly answer it. Check proposed arguments against the request and evidence.';

export async function proposals() {
  const rows = [];
  for (const [call, expected, prior, question = '月丘の価格を教えて。'] of cases) {
    const steps = [...prior, call];
    const calls = [];
    let captured;
    const provider = replay({
      next: () => steps.shift() ?? { text: 'Stop' },
      review(_, input) {
        if (!steps.length && !captured) captured = structuredClone(input.state);
        return captured ? 'blocked' : 'accept';
      },
    });
    const agent = createAgent({ model: aiSdk(provider), tools: fixture(calls, false), limits: { maxSteps: 5 } });
    await agent.run(question);
    assert.deepEqual(calls, prior);
    const [{ name, args }] = captured.proposal.calls;
    assert.deepEqual({ name, args }, call);
    const { links, ...state } = captured;
    assert.equal(Boolean(links?.length), ['listGroups', 'listStores'].includes(name));
    for (const variant of 'ABC') {
      const review = reviewQuestion('operation', true);
      if (variant !== 'A') review.criteria.accept += ' ' + instruction;
      const input = { questions: { review }, state: variant === 'C' ? captured : state };
      rows.push({ variant, name: name === 'listGroups' && !expected ? 'excluded' : name, expected, input });
    }
  }
  return rows;
}

export async function judge(model, row) {
  const start = performance.now();
  const result = await aiSdkDecisions(model)(row.input);
  const choice = result.answers?.review?.choice;
  if (!choice) throw Error('Missing verdict');
  return { choice, correct: (choice === 'accept') === row.expected, ms: Math.round(performance.now() - start) };
}

if (import.meta.main) {
  const rows = await proposals();
  if (process.argv.length === 2) {
    console.log(JSON.stringify(rows));
  } else {
    const [, , flag, path] = process.argv;
    if (flag !== '--live' || !path) throw Error('Expected --live <metered adapter path>');
    const adapter = await import(pathToFileURL(path).href);
    for (const { variant, name, expected, input } of rows) {
      const session = await adapter.connect({ suite: 'wine', id: variant + '-' + name, channel: 'sdk' });
      try {
        const result = await judge(session.connection.provider.models.routine, { input, expected });
        console.log(JSON.stringify({ variant, name, expected, ...result, usage: await session.settle() }));
      } finally {
        await session.close();
      }
    }
  }
}
