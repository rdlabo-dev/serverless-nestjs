import { infer } from './python-model.js';
import { demos } from './demos.js';

let worker;
export function pythonSession(id, provider) {
  if (provider && id === 'walkthrough') throw Error('Scripted walkthrough only');
  const demo = demos[id];
  const thread = crypto.randomUUID();
  return {
    /** @returns {Promise<import('./src/trace').Trace | null>} */
    async ask(question) {
      const call = provider ? null : demo.parse(question);
      if (!provider && !call) return null;
      worker ??= new globalThis.Worker('./python/worker.js', { type: 'module' });
      return new Promise((resolve, reject) => {
        const finish = () => {
          worker.onmessage = worker.onerror = null;
        };
        worker.onerror = () => {
          finish();
          worker.terminate();
          worker = undefined;
          reject(Error('Unable to load Python'));
        };
        worker.onmessage = async ({ data }) => {
          if (data.input) {
            try {
              const value = await infer(provider, data.input);
              worker.postMessage({ type: 'response', value });
            } catch {
              worker.postMessage({ type: 'response', error: true });
            }
          } else {
            finish();
            if (data.error) reject(Error('Python run failed'));
            else resolve(data.result);
          }
        };
        worker.postMessage({
          thread,
          source: demo.source,
          question,
          args: JSON.stringify(call?.args ?? null),
          name: call?.name ?? '',
          live: !!provider,
        });
      });
    },
  };
}
