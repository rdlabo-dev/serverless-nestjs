import { reviewQuestion } from '../sdk/typescript/core/dist/loop/repair.js';
import { readChoice } from '../sdk/typescript/core/dist/routing/jev.js';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAgent } from '@agent-inside/core';
import { workersJev } from '@agent-inside/core/cloudflare';
import { tasks, fixture, grade, instructions } from './cases.mjs';

import { script, replay } from './replay.mjs';

// Standalone counterfactual. The production runtime sends no answer review.
async function capture(task) {
  const calls = [];
  const scenario = script(task, calls);
  let messages;
  const provider = replay(
    {
      ...scenario,
      next(body) {
        messages = structuredClone(body.input);
        return scenario.next(body);
      },
    },
    true,
  );
  const question = task.context + '\n' + task.question;
  const turn = await createAgent({ model: provider, tools: fixture(task, calls) }).run(question, {
    instructions,
    limits: { maxSteps: 5 },
  });
  assert.ok(grade(task, turn.text, calls).success, task.id);
  const request = {
    questions: { review: reviewQuestion('answer') },
    state: { question, messages, proposal: { answer: turn.text } },
  };
  return { request, calls };
}

// Inject a decision function only for an explicit paid run. Grade independently.
export async function compareReviews(decide) {
  const rows = [];
  for (const [index, task] of tasks.entries()) {
    const { request, calls } = await capture(task);
    const { state, questions } = request;
    const messages = state.messages.filter(m => m.role !== 'system');
    assert.ok(state.messages.some(m => m.role === 'system' && m.content.includes(instructions)));
    const compact = [{ role: 'system', content: instructions }, ...messages];
    const wrong = { ...task.expected };
    const key = Object.keys(wrong)[0];
    if (key === 'ask') wrong.ask = wrong.ask === 'date' ? 'week' : 'date';
    else wrong[key]++;
    for (const [i, answer] of [state.proposal.answer, JSON.stringify(wrong)].entries()) {
      const valid = grade(task, answer, calls).success;
      assert.equal(valid, i === 0);
      const order = (index + i) % 2 ? ['short', 'full'] : ['full', 'short'];
      for (const variant of order) {
        const input = {
          questions,
          state: { ...state, proposal: { answer }, messages: variant === 'short' ? compact : state.messages },
        };
        const row = { id: task.id, variant, valid, bytes: Buffer.byteLength(JSON.stringify(input)) };
        if (decide) {
          const start = performance.now();
          const result = await decide(input);
          const review = readChoice(result?.answers, 'review', questions.review);
          assert.ok(review, 'Invalid review for ' + task.id);
          Object.assign(row, {
            verdict: review.choice,
            correct: (review.choice === 'accept') === valid,
            inputTokens: result.inputTokens,
            ms: Math.round(performance.now() - start),
          });
        }
        rows.push(row);
      }
    }
  }
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , flag, adapter, gateway] = process.argv;
  if (flag && (flag !== '--live' || !adapter || !gateway)) {
    throw Error('Expected --live <local QA module> <gateway ID>');
  }
  const session = flag && (await (await import(pathToFileURL(adapter).href)).connect());
  try {
    const rows = await compareReviews(session && workersJev(session, gateway));
    const summary = ['full', 'short'].map(variant => {
      const sample = rows.filter(row => row.variant === variant);
      return {
        variant,
        bytes: sample.reduce((n, row) => n + row.bytes, 0),
        ...(session && {
          inputTokens: sample.reduce((n, row) => n + row.inputTokens, 0),
          falseAccepts: sample.filter(row => !row.valid && !row.correct).length,
          falseRejects: sample.filter(row => row.valid && !row.correct).length,
        }),
      };
    });
    console.log(JSON.stringify({ source: session ? 'cloudflare' : 'offline', summary, rows }, null, 2));
  } finally {
    await session?.close();
  }
}
