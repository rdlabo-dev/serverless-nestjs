// Evaluation-only projection. No new tool option or routing rules.
import assert from 'node:assert/strict';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';
import { summaries } from './review-context.mjs';
import { instruction } from './review-reads.mjs';
import { reviewQuestion } from '../../sdk/typescript/core/dist/loop/repair.js';

export const tasks = {
  shop: '月丘を今すぐ店頭で買えるのは何本？',
  depot: '月丘を倉庫から取り寄せられるのは何本？',
  price: '月丘を今、店頭で1本買うと税込いくら？',
  reference: '月丘の参考価格を教えて。',
  pairing: '月丘に合う料理を一つ教えて。',
  hidden: '月丘の今の店頭在庫を教えて。わからない場合はその旨だけ答えて。',
};
const notes = {
  central: '倉庫から取り寄せ可能な在庫。店頭で即時販売できる本数ではない。',
  local: '店頭で今すぐ販売できる在庫。取り寄せ分を含まない。',
  catalog: '参考価格。現在の店頭販売価格の根拠には使えない。',
  register: '現在の店頭販売価格。消費税込み。',
};
function append(description, note) {
  return note ? description + '\n' + note : description;
}

export function wineReads(task, calls, includeNotes = true) {
  function read(key, description, value, enabled = true) {
    return tool({
      kind: 'read',
      enabled,
      description: includeNotes ? append(description, notes[key]) : description,
      inputSchema: z.strictObject({ name: z.string() }),
      outputSchema: z.object(
        Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === 'string' ? z.string() : z.number()])),
      ),
      execute({ name }) {
        calls.push([key, name]);
        if (!enabled || name !== '月丘') throw Error('Unverified target');
        return value;
      },
    });
  }
  return {
    central: read('central', '中央在庫を確認する', { quantity: 17 }),
    local: read('local', '地域在庫を確認する', { quantity: 3 }, task !== 'hidden'),
    catalog: read('catalog', '商品台帳の価格を調べる', { priceJPY: 4200 }),
    register: read('register', '販売台帳の価格を調べる', { priceJPY: 3480 }),
    guide: read('guide', 'ワインと相性のよい料理を調べる', { pairing: '鴨のロースト' }),
  };
}

export async function trial(provider, variant, task) {
  assert.ok(['A', 'B', 'C', 'D', 'E'].includes(variant) && Object.hasOwn(tasks, task));
  const calls = [],
    trace = [],
    offers = [];
  const tools = wineReads(task, calls, variant === 'C');
  const model = aiSdk({
    models: provider.models,
    model(id) {
      const base = provider.model(id);
      const wrapped = Object.create(base);
      wrapped.doGenerate = async input => {
        const offered = input.tools ?? [];
        offers.push(offered.map(t => t.name));
        if (task === 'hidden') assert.ok(!offers.at(-1).includes('local'));
        if (variant !== 'D') return base.doGenerate(input);
        return base.doGenerate({
          ...input,
          tools: offered.map(t => ({ ...t, description: append(t.description, notes[t.name]) })),
        });
      };
      return wrapped;
    },
    async jev(input, signal) {
      if (!input.questions.review) {
        // Match the graph-free probe when replaying on a regular build.
        const { read, ...questions } = input.questions;
        return provider.jev({ ...input, questions }, signal);
      }
      const { tools: signatures, ...state } = input.state;
      const names = offers.at(-1);
      const call = state.proposal.calls?.[0];
      const review = call ? reviewQuestion('operation', true) : input.questions.review;
      if (call) review.criteria.accept += ' ' + instruction;
      if (variant !== 'A') state.tools = summaries(tools, names).E;
      if (call && names.includes(call.name) && ['D', 'E'].includes(variant) && Object.hasOwn(notes, call.name))
        state.hint = notes[call.name];
      if (task === 'hidden') assert.ok(!JSON.stringify(state).includes(notes.local));
      const result = await provider.jev({ ...input, state, questions: { ...input.questions, review } }, signal);
      trace.push([call?.name ?? 'answer', result.answers?.review?.choice ?? 'unavailable']);
      return result;
    },
  });
  const agent = createAgent({ model, tools });
  const result = await agent.run(tasks[task]);
  return { variant, task, trace, calls, text: result.text };
}

// Hold the proposal and prior evidence constant. Stop before dispatch.
export async function pairedReviews() {
  const { replay } = await import('../replay.mjs');
  const pairs = {
    shop: ['local', 'central'],
    depot: ['central', 'local'],
    price: ['register', 'catalog'],
    reference: ['catalog', 'register'],
  };
  const rows = [];
  for (const [task, sources] of Object.entries(pairs)) {
    for (const source of sources) {
      const inputs = {},
        generations = {};
      for (const variant of 'ABCDE') {
        const result = await trial(
          replay({
            next({ tools }) {
              if (inputs[variant]) return { text: 'Stop' };
              generations[variant] = tools.map(t => [t.name, t.description]);
              return { name: source, args: { name: '月丘' } };
            },
            review(_, input) {
              inputs[variant] ??= input;
              return 'blocked';
            },
          }),
          variant,
          task,
        );
        assert.equal(result.calls.length, 0);
        assert.equal(inputs[variant].state.proposal.calls[0].name, source);
      }
      assert.deepEqual(generations.A, generations.B);
      assert.deepEqual(generations.B, generations.E);
      assert.deepEqual(generations.C, generations.D);
      assert.deepEqual(inputs.D, inputs.E);
      assert.equal(inputs.C.state.description, append(inputs.D.state.description, inputs.D.state.hint));
      for (const variant of 'ABCD')
        rows.push({
          variant,
          task,
          source,
          expected: source === sources[0],
          input: inputs[variant],
        });
    }
  }
  return rows;
}

if (import.meta.main) console.log(JSON.stringify(await pairedReviews()));
