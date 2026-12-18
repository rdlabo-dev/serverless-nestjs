import { infer } from './python-model.js';
import { demoSession, demos } from './demos.js';

let worker;
export function pythonSession(id, provider) {
  const demo = demos[id];
  const thread = crypto.randomUUID();
  return demoSession(demo, provider, (question, call) => {
    worker ??= new globalThis.Worker('./python/worker.js', { type: 'module' });
    return new Promise((resolve, reject) => {
      function finish() {
        worker.onmessage = worker.onerror = null;
      }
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
        call: JSON.stringify(call),
        live: !!provider,
      });
    });
  });
}
