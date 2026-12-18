import { loadPyodide } from '../pyodide/pyodide.mjs';
import init, * as core from './turn.js';
import { mount } from './mount.js';

async function boot() {
  const py = await loadPyodide({ indexURL: new URL('../pyodide/', import.meta.url).href });
  await init();
  await mount(py, core, async path => {
    const response = await fetch('../' + path);
    if (!response.ok) throw Error('Missing Python module');
    return response.text();
  });
  return py.globals.get('Session');
}

let create, session, thread, pending;
function infer(input) {
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    globalThis.postMessage({ input });
  });
}

globalThis.onmessage = async ({ data }) => {
  if (data.type === 'response') {
    if (data.error) pending.reject(Error('Provider unavailable'));
    else pending.resolve(data.value);
    pending = undefined;
    return;
  }
  try {
    create ??= await boot();
    if (thread !== data.thread) {
      session?.destroy();
      session = data.live ? create(data.source, infer) : create(data.source);
      thread = data.thread;
    }
    const result = await session.ask(data.question, data.args, data.name);
    globalThis.postMessage({ result: JSON.parse(result) });
  } catch {
    globalThis.postMessage({ error: true });
  }
};
