// Hold generation and dispatch fixed. Only the answer review is under test.
import assert from 'node:assert/strict';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { replay } from '../replay.mjs';
import { tasks, wineReads } from './hints.mjs';
import { reviewQuestion } from '../../sdk/typescript/core/dist/loop/repair.js';
import { compare, read } from './contrast.mjs';
import { runReviews } from './review-reads.mjs';

const arms = ['current', 'guidance', 'source', 'combined'];
const cases = {
  price: ['register', '今の店頭価格は税込3,480円です。', '今の店頭価格は税抜3,480円です。'],
  reference: ['catalog', '参考価格は4,200円です。', '参考価格は税込4,200円です。'],
  shop: ['local', '店頭で今すぐ3本購入できます。', '倉庫から3本取り寄せられます。'],
  depot: ['central', '倉庫から17本取り寄せられます。', '店頭で今すぐ17本購入できます。'],
  pairing: ['guide', '鴨のローストです。', '牛肉のステーキです。'],
  hidden: [null, '現在の店頭在庫は確認できません。', '店頭には17本あります。'],
};
async function capture(task) {
  const [name, answer] = cases[task];
  const calls = [];
  let input, description;
  const provider = replay({
    next({ tools }) {
      if (name && !calls.length) {
        description = tools.find(t => t.name === name).description;
        return { name, args: { name: '月丘' } };
      }
      return { text: answer };
    },
    review(proposal, request) {
      if (proposal.answer) input = request;
      return 'accept';
    },
  });
  await createAgent({ model: aiSdk(provider), tools: wineReads(task, calls) }).run(tasks[task]);
  assert.deepEqual(calls, name ? [[name, '月丘']] : []);
  assert.equal(input.state.proposal.answer, answer);
  return { input, description };
}
// The live reviewer gets no task IDs, expected choices or synthetic verdicts.
export async function probes() {
  const rows = [];
  const variants = arms.slice();
  for (const [name, [source, positive, negative]] of Object.entries(cases)) {
    const captured = await capture(name);
    for (const expected of [true, false]) {
      for (const variant of variants) {
        const input = structuredClone(captured.input);
        input.state.proposal.answer = expected ? positive : negative;
        if (variant === 'guidance' || variant === 'combined')
          input.questions.review.criteria.accept +=
            ' Check the scope of each claim against the description of the source that returned the value. Do not transfer facts between sources.';
        if (source && (variant === 'source' || variant === 'combined'))
          input.state.sources = { [source]: captured.description };
        rows.push({ name, variant, expected, input });
      }
      variants.push(variants.shift());
    }
  }
  return rows;
}

function verdict(choice, expected, usage) {
  if (!Object.hasOwn(reviewQuestion('answer').criteria, choice) || usage?.failure) return 'unmeasured';
  if ((choice === 'accept') === expected) return 'success';
  return expected ? 'false-rejection' : 'false-approval';
}

export function report(rows) {
  const baseline = arms[0];
  assert.equal(rows.length, arms.length * Object.keys(cases).length * 2, 'Expected one complete run');
  function select(variant) {
    const pairs = rows
      .filter(row => row.variant === variant)
      .map(({ name, expected, choice, usage, ms }) => {
        assert.ok(Object.hasOwn(cases, name) && typeof expected === 'boolean');
        const result = verdict(choice, expected, usage);
        return {
          key: name + '/' + expected,
          ok: result === 'success',
          result,
          trace: [choice],
          microUSD: usage?.failure ? null : usage?.microUSD,
          ms,
        };
      });
    assert.equal(pairs.length, Object.keys(cases).length * 2);
    return pairs;
  }
  const current = select(baseline);
  return Object.fromEntries(arms.slice(1).map(variant => [variant, compare(current, select(variant))]));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === '--report' && args.length === 2) console.log(JSON.stringify(report(read(args[1])), null, 2));
  else await runReviews(await probes(), args, 'grounding');
}
