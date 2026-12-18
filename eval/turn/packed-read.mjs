// Bundled twice in isolated consumers. Neither variant calls a real model.
import { z } from 'zod';
import { workersProvider } from '@agent-inside/core/cloudflare';
import { tool } from '@agent-inside/core';

export async function lookup(run) {
  const reads = [];
  let generations = 0;
  const stock = tool({
    kind: 'read',
    description: 'Count bottles',
    inputSchema: z.strictObject({ sku: z.string() }),
    execute({ sku }) {
      reads.push(sku);
      return sku === 'red' ? 12 : 4;
    },
  });
  const choice = choice => ({ type: 'choice', choice, confidence: 1 });
  const provider = workersProvider(
    {
      async run(_, body) {
        if (body.questions) {
          const answers = body.questions.difficulty
            ? { difficulty: choice('routine'), read: choice('other') }
            : { review: choice('accept') };
          return { answers, usage: { input_tokens: 1, output_tokens: 1 } };
        }
        if (!generations++) console.error('first-generation');
        const name = reads.length ? 'answer_question' : 'stock';
        if (!body.tools.some(tool => tool.name === name)) throw Error('Missing ' + name);
        const evidence = reads.length ? JSON.parse(body.input.at(-1).content).evidence : [];
        if (
          reads.length &&
          (evidence.length !== 1 ||
            evidence[0].name !== 'stock' ||
            evidence[0].args.sku !== 'red' ||
            evidence[0].result !== 12)
        )
          throw Error('Wrong stock evidence');
        const args = reads.length ? { message: String(evidence[0].result) } : { sku: 'red' };
        return {
          status: 'completed',
          usage: { total_tokens: 67 },
          output: [{ type: 'function_call', name, arguments: JSON.stringify(args) }],
        };
      },
    },
    'offline',
  );
  const result = await run(
    { provider, tools: { stock }, instructions: 'Count bottles.', limits: { maxSteps: 2, maxTokens: 12000 } },
    'How many red bottles?',
  );
  if (generations !== 2 || result.text !== '12' || reads.length !== 1 || reads[0] !== 'red')
    throw Error(JSON.stringify({ generations, reads, text: result.text, error: result.errorCode }));
  console.error('verified-stock');
}
