// Synthetic generation and charges for local replay and capturing review inputs.
import assert from 'node:assert/strict';
import { MockLanguageModelV3 } from 'ai/test';
import { workersProvider } from '@agent-inside/core/cloudflare';

export const ids = { routine: 'routine', reasoning: 'reasoning', advanced: 'advanced' };
export const rates = Object.fromEntries(
  Object.keys(ids).map((tier, i) => [tier, { input: 2 ** i, output: 2 ** (i + 1) }]),
);
function choice(choice) {
  return { type: 'choice', choice, confidence: 1 };
}

export function script(task, calls, maxParallelReads = 1) {
  const names = task.expected.ask ? [] : Object.keys(task.expected);
  return {
    difficulty: names.length > 1 ? 'reasoning' : 'routine',
    read: names.length === 1 ? names[0] : 'other',
    next() {
      const batch = names
        .slice(calls.length, calls.length + maxParallelReads)
        .map(name => ({ name, args: task.product ? { product: task.product } : { day: task.day } }));
      if (batch.length) return batch.length === 1 ? batch[0] : { calls: batch };
      return {
        text: JSON.stringify(names.length ? Object.fromEntries(calls.map(c => [c.name, c.value])) : task.expected),
      };
    },
  };
}

export function replay({ next, difficulty = 'routine', read = 'other', review = () => 'accept' }, workers = false) {
  function answers(input) {
    const { questions, state } = input;
    return questions.difficulty
      ? { difficulty: choice(difficulty), read: choice(typeof read === 'function' ? read(input) : read) }
      : { review: choice(review(state.proposal, input)) };
  }
  if (workers)
    return workersProvider(
      {
        async run(_, body) {
          if (body.questions) {
            return { result: { answers: answers(body), usage: { input_tokens: 1, output_tokens: 1 } } };
          }
          const proposal = next(body);
          const output =
            proposal.output ??
            (proposal.calls ?? [proposal]).map(({ name = 'answer_question', args, text }) => {
              assert.ok(
                body.tools.some(t => t.name === name),
                'Unavailable tool: ' + name,
              );
              return { type: 'function_call', name, arguments: JSON.stringify(args ?? { message: text }) };
            });
          return {
            status: 'completed',
            output,
            usage: { total_tokens: 67 },
          };
        },
      },
      'replay',
    );

  let step = 0;
  return {
    models: ids,
    jev: async input => ({
      answers: answers(input),
      tokens: 2,
      inputTokens: 1,
      outputTokens: 1,
      cost: 0.000001,
    }),
    model: modelId =>
      new MockLanguageModelV3({
        modelId,
        async doGenerate(input) {
          const { name, args, text, content, calls = name ? [{ name, args }] : [] } = next(input);
          return {
            content:
              content ??
              (calls.length
                ? calls.map(c => ({
                    type: 'tool-call',
                    toolCallId: 'c' + step++,
                    toolName: c.name,
                    input: JSON.stringify(c.args),
                  }))
                : [{ type: 'text', text }]),
            finishReason: { unified: calls.length ? 'tool-calls' : 'stop', raw: undefined },
            usage: { inputTokens: { total: modelId === ids.routine ? 64 : 4 }, outputTokens: { total: 3 } },
            warnings: [],
          };
        },
      }),
  };
}
