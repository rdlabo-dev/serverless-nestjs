import { loadPyodide } from 'pyodide';
import { readFile } from 'node:fs/promises';
import init, * as core from './python/turn.js';
import { mount } from './python/mount.js';

export async function pythonRuntime() {
  const py = await loadPyodide();
  await init({ module_or_path: await readFile('python/turn_bg.wasm') });
  await mount(py, core, path =>
    readFile(path.replace('agent_inside/', '../sdk/python/agent_inside/').replace('examples/', ''), 'utf8'),
  );
  return py.globals.get('Session');
}

let runtime;
export async function localPythonSession(id, provider) {
  const { infer } = await import('./python-model.js');
  const { demos } = await import('./demos.js');
  const demo = demos[id];
  if (!demo || id === 'walkthrough') throw Error('Unsupported live demo');
  const create = await (runtime ??= pythonRuntime());
  const session = create(demo.source ?? Object.keys(demo.tools)[0], input => infer(provider, input));
  return {
    async ask(question) {
      return JSON.parse(await session.ask(question, 'null', ''));
    },
    close() {
      session.destroy();
    },
  };
}
