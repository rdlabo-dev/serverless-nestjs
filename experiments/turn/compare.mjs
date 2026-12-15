import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

import cases from './cases.json' with { type: 'json' };
import { reference } from './baseline.mjs';

await build({ entryPoints: ['host.ts'], outfile: 'dist/host.js', format: 'esm', bundle: true });
const { initSync, replay } = await import('./dist/host.js');
const wasm = readFileSync('dist/turn_probe_bg.wasm');
const start = performance.now();
const module = new WebAssembly.Module(wasm);
const runtime = initSync({ module });
console.log({ wasmBytes: wasm.length, gzipBytes: gzipSync(wasm).length,
  initMs: performance.now() - start, memoryBytes: runtime.memory.buffer.byteLength });
const node = await Promise.all(cases.map(replay));
const python = JSON.parse(execFileSync('.venv/bin/python', ['-I', 'host.py'], { input: JSON.stringify(cases) }));
assert.deepEqual(python, node);
for (const [i, { evidence, ...trace }] of node.entries()) {
  assert.deepEqual(trace, reference[i], cases[i].question);
  assert.deepEqual(evidence, cases[i].evidence, cases[i].question);
}

const worker = new Miniflare({
  telemetry: { enabled: false },
  workers: [{ config: { name: 'probe', compatibilityDate: '2026-06-01',
    manifest: { mainModule: 'worker.mjs', modules: {
      'worker.mjs': { type: 'esm', contents: `
        import { initSync, replay } from './host.js';
        import module from './turn_probe_bg.wasm';
        initSync({ module });
        export default { async fetch(request) {
          return Response.json(await Promise.all((await request.json()).map(replay)));
        }};
      ` },
      'turn_probe_bg.wasm': { type: 'wasm', contents: wasm },
      'host.js': { type: 'esm', contents: readFileSync('dist/host.js', 'utf8') },
    } },
  } }],
});
try {
  const response = await worker.dispatchFetch('https://probe.example/', {
    method: 'POST', body: JSON.stringify(cases),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), node);
} finally {
  await worker.dispose();
}
console.log(cases.length + ' cases passed on SDK, Workers, Node/Wasm, workerd/Wasm and Python.');
