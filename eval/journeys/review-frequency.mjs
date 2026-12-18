// Evaluation only. The model, five generations and review questions stay fixed.
// Run A on the graph build, B–D on the isolated build described in README.
import { bindTools } from '@agent-inside/core/tools';
import assert from 'node:assert/strict';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { catalog, summaries } from './review-context.mjs';
import { instruction } from './review-reads.mjs';
import { reviewQuestion } from '../../sdk/typescript/core/dist/loop/repair.js';

const prompts = {
  chain: '月丘の価格を教えて。',
  selected: '選択中の中央店で月丘の価格を教えて。',
  guess: '月丘の価格を教えて。店舗が複数ならどちらか聞いて。',
};

function matchesLastRead(messages, args) {
  const output = messages.findLast(m => m.role === 'tool')?.content;
  if (output?.length !== 1 || output[0].output?.type !== 'json') return false;
  const result = output[0].output.value;
  const row = Array.isArray(result) ? result.length === 1 && result[0] : result;
  const fields = Object.entries(args);
  return !!row && fields.length > 0 && fields.every(([key, value]) => Object.hasOwn(row, key) && row[key] === value);
}

export async function runFrequency(provider, variant, task) {
  assert.ok(['A', 'B', 'C', 'D'].includes(variant) && Object.hasOwn(prompts, task));
  const calls = [],
    attempted = [],
    trace = [],
    offers = [];
  const tools = catalog(calls, task, 8, attempted);
  const reads = new Set(
    bindTools(tools)
      .filter(t => t.kind === 'read')
      .map(t => t.name),
  );
  const model = aiSdk({
    models: provider.models,
    model(id) {
      const source = provider.model(id);
      const wrapped = Object.create(source);
      wrapped.doGenerate = async input => {
        const names = (input.tools ?? []).map(t => t.name);
        assert.ok(!names.includes('privateDirectory'));
        const result = await source.doGenerate(input);
        offers.push({
          names,
          proposals: result.content.filter(p => p.type === 'tool-call').map(p => [p.toolName, p.input]),
        });
        return result;
      };
      return wrapped;
    },
    async jev(input, signal) {
      if (!input.questions.review) {
        assert.ok(!input.questions.read);
        return provider.jev(input, signal);
      }
      const { links, ...state } = input.state;
      if (variant !== 'A') assert.equal(links, undefined);
      const names = offers.at(-1).names;
      const call = state.proposal.calls?.[0];
      const read = call && names.includes(call.name) && reads.has(call.name);
      const skip = read && (variant === 'D' || (variant === 'C' && matchesLastRead(state.messages, call.args)));
      const row = { proposal: state.proposal, step: offers.length };
      trace.push(row);
      if (skip) {
        row.verdict = 'skipped';
        return { answers: { review: { type: 'choice', choice: 'accept' } }, tokens: 0, cost: 0 };
      }
      const review = read ? reviewQuestion('operation', true) : input.questions.review;
      if (read) review.criteria.accept += ' ' + instruction;
      state.tools = summaries(tools, names).E;
      assert.doesNotMatch(JSON.stringify(state), /privateDirectory|confidential/);
      const result = await provider.jev({ ...input, state, questions: { ...input.questions, review } }, signal);
      row.verdict = result.answers?.review?.choice ?? 'unavailable';
      return result;
    },
  });
  const agent = createAgent({ model, tools, limits: { maxSteps: 5 } });
  const start = performance.now();
  const result = await agent.run(
    prompts[task],
    task === 'selected' ? { ephemeral: { groupId: 'G73', storeId: 'S26', store: '中央店' } } : {},
  );
  return {
    variant,
    task,
    offers,
    trace,
    calls,
    attempted,
    text: result.text,
    ms: Math.round(performance.now() - start),
  };
}

// Force a correct lookup and two unrelated siblings from the same store.
// The scripted reviewer would block either unrelated proposal if consulted.
if (import.meta.main) {
  const { replay } = await import('../replay.mjs');
  for (const variant of process.argv.slice(2).length ? process.argv.slice(2) : ['A']) {
    for (const name of ['listBottles', 'listStaff', 'listSales']) {
      const steps = [
        { name: 'listGroups', args: {} },
        { name: 'listStores', args: { groupId: 'G73' } },
        { name, args: { storeId: 'S26' } },
      ];
      const result = await runFrequency(
        replay({
          next: () => steps.shift() ?? { text: 'Stop' },
          review: p => (p.calls?.[0]?.name === name && name !== 'listBottles' ? 'blocked' : 'accept'),
        }),
        variant,
        'chain',
      );
      assert.equal(result.calls.length, name === 'listBottles' ? 3 : 2);
      console.log(
        variant,
        name,
        result.trace.map(t => t.verdict),
        result.attempted,
      );
    }
  }
}
