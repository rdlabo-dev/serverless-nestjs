// Only for the offline examples. A SKU goes in, a stock call comes out.
// The second generation reads the actual tool result. No language understanding.
import { MockLanguageModelV3 } from 'ai/test';

import { z } from 'zod';
const stock = z.object({ sku: z.string(), count: z.number() });
const model = new MockLanguageModelV3({
  modelId: 'local',
  async doGenerate({ prompt }) {
    const last = prompt.at(-1);
    if (!last) throw Error('Missing prompt');
    let part;
    if (last.role === 'tool') {
      const value = z
        .object({ output: z.object({ value: z.union([stock, z.object({ retainedFields: stock })]) }) })
        .parse(last.content[0]).output.value;
      const { sku, count } = 'retainedFields' in value ? value.retainedFields : value;
      part = {
        type: 'text' as const,
        text: count === undefined ? 'The result was omitted.' : sku + ': ' + count + ' bottles',
      };
    } else {
      const sku =
        typeof last.content === 'string' ? last.content : z.object({ text: z.string() }).parse(last.content[0]).text;
      part = {
        type: 'tool-call' as const,
        toolCallId: crypto.randomUUID(),
        toolName: 'stock',
        input: JSON.stringify({ sku }),
      };
    }
    return {
      content: [part],
      finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls', raw: undefined } as const,
      usage: {
        inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 2, text: 2, reasoning: undefined },
      },
      warnings: [],
    };
  },
});
function choice(choice: string) {
  return { type: 'choice', choice, confidence: 1 };
}
export const provider = {
  models: { routine: model, reasoning: model, advanced: model },
  async jev({ questions }: { questions: Record<string, unknown> }) {
    return {
      tokens: 1,
      answers: questions.difficulty
        ? { difficulty: choice('routine'), read: choice('stock') }
        : { review: choice('accept') },
    };
  },
};
