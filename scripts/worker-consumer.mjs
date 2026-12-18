import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

// Bundle the installed package with the Workers condition. workerd requires
// compiled Wasm modules and rejects dynamic compilation from embedded bytes.
export async function checkWorker(cwd) {
  // Auth only needs the shared permission runtime, even through the root entry point.
  const { metafile } = await build({
    stdin: { resolveDir: cwd, contents: "export { scopeGrant } from '@agent-inside/core';" },
    bundle: true,
    conditions: ['workerd'],
    external: ['*.wasm'],
    format: 'esm',
    metafile: true,
    write: false,
  });
  const inputs = Object.keys(Object.values(metafile.outputs)[0].inputs);
  assert.ok(
    inputs.every(path => !path.includes('/dist/agent/')),
    'scopeGrant bundled the agent runtime',
  );

  const { outputFiles } = await build({
    stdin: {
      resolveDir: cwd,
      contents: `
        import { answerStock } from './examples/typescript/worker.mjs';
        const AI = { async run(model, input) {
          if (input.questions) {
            const key = Object.keys(input.questions)[0];
            const choice = key === 'difficulty' ? 'routine' : 'accept';
            return { result: { usage: {input_tokens:1, output_tokens:1}, answers: { [key]: { type: 'choice', choice, confidence: 1 } } } };
          }
          return { status: "completed", usage:{total_tokens:7}, output: [
            input.input.at(-1).content.includes('"count":12')
              ? {type: 'function_call', name: 'answer_question', arguments: JSON.stringify({ message: 'red: 12' })}
              : {type: 'function_call', name: 'stock', arguments: JSON.stringify({ sku: 'red' })}
          ] };
        }};
        export default { fetch(request) {
          return answerStock({AI, GATEWAY_ID:'stock'}, request, async () => 12);
        }};
      `,
    },
    bundle: true,
    conditions: ['workerd'],
    format: 'esm',
    write: false,
    plugins: [
      {
        name: 'compiled-wasm',
        setup(builder) {
          builder.onResolve({ filter: /\.wasm$/ }, () => ({ path: './turn.wasm', external: true }));
        },
      },
    ],
  });
  const modules = {
    'worker.mjs': { type: 'esm', contents: outputFiles[0].text },
    'turn.wasm': {
      type: 'wasm',
      contents: readFileSync(join(cwd, 'node_modules/@agent-inside/core/turn.wasm')),
    },
  };
  const worker = new Miniflare({
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'consumer',
          compatibilityDate: '2026-06-01',
          manifest: { mainModule: 'worker.mjs', modules },
        },
      },
    ],
  });
  try {
    const response = await worker.dispatchFetch('https://example.test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'stock?' }),
    });
    assert.deepEqual((await response.json()).data, { text: 'red: 12', finishReason: 'completed' });
  } finally {
    await worker.dispose();
  }
}
