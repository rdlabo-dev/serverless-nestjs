import { infer } from './python-model.js';
import { demos } from './demos.js';

let worker;
export function pythonSession(id, provider) {
  if (provider && id === 'walkthrough') throw Error('Scripted walkthrough only');
  const demo = demos[id];
  const thread = crypto.randomUUID();
  const source = demo.source ?? Object.keys(demo.tools)[0];
  return {
    /** @returns {Promise<import('./src/trace').Trace | null>} */
    async ask(question) {
      const args = provider ? null : demo.parse(question);
      if (!provider && !args) return null;
      const name =
        id === 'walkthrough' && question === 'Reserve'
          ? 'reserve'
          : id === 'shared' && /^shortage /i.test(question)
            ? 'shortage'
            : Object.keys(demo.tools)[0];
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
        worker.postMessage({ thread, source, question, args: JSON.stringify(args), name, live: !!provider });
      });
    },
  };
}
