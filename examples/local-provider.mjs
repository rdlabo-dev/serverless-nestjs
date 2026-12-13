// Only for the offline examples. A SKU goes in, a stock call comes out.
// The second generation reads the actual tool result. No language understanding.
import { MockLanguageModelV3 } from 'ai/test';

const model = new MockLanguageModelV3({
  modelId: 'local',
  async doGenerate({ prompt }) {
    const last = prompt.at(-1);
    let part;
    if (last.role === 'tool') {
      const value = last.content[0].output.value;
      const { sku, count } = value.retainedFields ?? value;
      part = { type: 'text', text: count === undefined ? 'The result was omitted.' : sku + ': ' + count + ' bottles' };
    } else {
      const sku = typeof last.content === 'string' ? last.content : last.content[0].text;
      part = { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName: 'stock', input: JSON.stringify({ sku }) };
    }
    return {
      content: [part],
      finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls', raw: undefined },
      usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
      warnings: [],
    };
  },
});
const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
export const localProvider = {
  models: { routine: model, reasoning: model, advanced: model },
  async jev({ questions }) {
    return {
      tokens: 1,
      answers: questions.difficulty
        ? { difficulty: choice('routine'), read: choice('stock') }
        : { review: choice('accept') },
    };
  },
};
