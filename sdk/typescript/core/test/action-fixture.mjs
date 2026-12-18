import { MockLanguageModelV3 } from 'ai/test';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

export function actionSdk(log, args = { sku: 'red' }, toolName = 'reserve') {
  let first = true;
  const model = new MockLanguageModelV3({
    modelId: 'stock',
    async doGenerate({ prompt }) {
      log.push(prompt);
      const part = first
        ? { type: 'tool-call', toolCallId: 'write', toolName, input: JSON.stringify(args) }
        : {
            type: 'text',
            text: JSON.stringify(prompt).includes('matching this schema') ? '{"ok":true}' : 'Handled.',
          };
      first = false;
      return {
        content: [part],
        finishReason: { unified: part.type === 'text' ? 'stop' : 'tool-calls' },
        usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
        warnings: [],
      };
    },
  });
  return {
    models: { routine: model, reasoning: model, advanced: model },
    async jev(input) {
      log.push(input);
      return localProvider.jev(input);
    },
  };
}

export function lockedStore() {
  const rows = new Map();
  let queue = Promise.resolve();
  return {
    rows,
    async load(key) {
      return rows.has(key) ? JSON.stringify({ schemaVersion: 1, state: rows.get(key) }) : undefined;
    },
    async save(key, value) {
      rows.set(key, JSON.parse(value).state);
    },
    withLock(key, fn) {
      const result = queue.then(fn);
      queue = result.catch(() => {});
      return result;
    },
  };
}
