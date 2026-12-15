// Only for the offline examples. A SKU goes in, a selected read comes out.
// The second generation reads the actual tool result. No language understanding.
import { MockLanguageModelV3 } from 'ai/test';

export function skuProvider(toolName, format) {
  return offlineProvider(toolName, (prompt) => {
    const last = prompt.at(-1);
    if (last.role === 'tool') {
      const value = last.content[0].output.value;
      return { type: 'text', text: format(value?.retainedFields ?? value) };
    }
    const sku = typeof last.content === 'string' ? last.content : last.content[0].text;
    return { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName, input: JSON.stringify({ sku }) };
  });
}

export function offlineProvider(toolName, next) {
  const model = new MockLanguageModelV3({
    modelId: 'local',
    async doGenerate({ prompt }) {
      const part = next(prompt);
      return {
        content: [part],
        finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls', raw: undefined },
        usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
        warnings: [],
      };
    },
  });
  const choice = (choice) => ({ type: 'choice', choice, confidence: 1 });
  return {
    models: { routine: model, reasoning: model, advanced: model },
    async jev({ questions }) {
      return {
        tokens: 1,
        answers: questions.difficulty
          ? { difficulty: choice('routine'), read: choice(toolName) }
          : { review: choice('accept') },
      };
    },
  };
}

export function formatStock({ sku, count }) {
  return count === undefined ? 'The result was omitted.' : sku + ': ' + count + ' bottles';
}

export const localProvider = skuProvider('stock', formatStock);
