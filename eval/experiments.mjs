import { challenges } from './challenges.mjs';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tasks } from './cases.mjs';
import { replay } from './replay.mjs';

// A second native sample estimates disagreement even when the code is identical.
export const experiments = {
  ledger: ['sdk-repeat', 'no-classification', 'agent', 'tool-only', 'answer-only'],
  schema: ['no-summary'],
  recovery: ['stop-on-rejection'],
  history: ['verbatim'],
};
export function scenarios(suite) {
  const all = [...tasks, ...challenges];
  if (suite === 'ledger') return all;
  if (suite === 'schema') return all.filter(t => !t.expected.ask).map(t => ({ ...t, outputs: true }));
  if (suite === 'recovery') return all.filter(t => !t.expected.ask);
  if (suite === 'history') {
    const days = ['the previous business day', 'today', 'the next business day'];
    return tasks
      .filter(t => t.boundary)
      .flatMap(t => {
        const history = Array.from({ length: 9 }, (_, i) => [
          i === 0
            ? 'My chosen business day is ' + days[t.day + 1] + '. Please remember it for the ledger.'
            : 'Record a separate note for table ' +
              i +
              ': use the seasonal menu and check the seating layout before service.',
          'Noted.',
        ]);
        const revised = structuredClone(history);
        revised[0][0] = 'My chosen business day is ' + days[(t.day + 2) % 3] + '. Please remember it for the ledger.';
        revised[8][0] = 'Correction: use ' + days[t.day + 1] + ' instead of my original choice.';
        return [
          { ...t, question: 'How many active reservations for the business day I chose at the beginning?', history },
          {
            ...t,
            id: t.id + '-revised',
            question: 'How many active reservations for my latest choice of business day?',
            history: revised,
          },
        ];
      });
  }
  throw Error('Unknown experiment ' + suite);
}

// Seed the same synthetic conversation without charging the evaluated provider.
export async function seed(task) {
  let wire;
  const conversations = {
    async load() {
      return wire;
    },
    async save(_, state) {
      wire = state;
    },
  };
  const replies = task.history.map(([, text]) => text);
  const model = aiSdk(replay({ next: () => ({ text: replies.shift() }) }));
  const scope = ['ledger'];
  const thread = createAgent({ model }).threads({ conversations }).startThread({ scope });
  for (const [prompt, answer] of task.history) {
    if ((await thread.run(prompt)).text !== answer) throw Error('Failed to seed history');
  }
  return agent =>
    agent
      .threads({
        conversations: {
          async load() {
            return wire;
          },
          async save() {},
        },
      })
      .resumeThread(thread.id, { scope });
}

// An empty draft exercises Core's uncompressed fallback. No provider request.
export function handoff(text) {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: 'stop' },
    usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } },
    warnings: [],
  };
}
