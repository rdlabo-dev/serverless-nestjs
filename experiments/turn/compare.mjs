import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

import fixtures from './cases.json' with { type: 'json' };
import { compactResult } from '../../packages/core/dist/context/live-evidence.js';
import { generationGate } from '../../packages/core/dist/loop/generation.js';
import { routeModel } from '../../packages/core/dist/routing/route-model.js';
import { reference, charges } from './baseline.mjs';

// Feed the same per-call SDK usage reports to each host, never the expected total.
const cases = fixtures.map((fixture, i) => ({ ...fixture, charges: charges[i] }));

await build({ entryPoints: ['host.ts'], outfile: 'dist/host.js', format: 'esm', bundle: true });
const { initSync, replay, Turn } = await import('./dist/host.js');
const wasm = readFileSync('dist/turn_probe_bg.wasm');
const start = performance.now();
const module = new WebAssembly.Module(wasm);
const runtime = initSync({ module });
console.log({ wasmBytes: wasm.length, gzipBytes: gzipSync(wasm).length,
  initMs: performance.now() - start, memoryBytes: runtime.memory.buffer.byteLength });
// Compare the full retry sequence against Core, including the saturated last tier.
const models = { routine: 'routine', reasoning: 'reasoning', advanced: 'advanced' };
const rates = {
  routine: { input: 1, output: 3, successRate: 0.25 },
  reasoning: { input: 2, output: 6 },
  advanced: { input: 1, output: 9 },
};
for (const policy of [
  {}, { classification: {} }, { classification: null },
  { classification: { choice: 'routine', confidence: 0.8 } },
  { classification: { choice: 'routine', confidence: 0.8 }, minConfidence: 0.9 },
  { classification: { choice: 'advanced' } }, { needsReasoning: true },
  { rates: {
    routine: { input: 15 * 1e-6, output: 15 * 3e-6, successRate: 0.5 },
    reasoning: { input: 30 * 1e-6, output: 30 * 3e-6 },
  } },
  { rates }, { rates, eligible: ['advanced', 'routine'] },
  { rates: { reasoning: rates.reasoning } },
  { rates: { ...rates, routine: { input: 5, output: 8, successRate: null } } },
  { rates: { ...rates, routine: { ...rates.routine, cachedInput: -1 } } },
  { rates: { ...rates, routine: { ...rates.routine, successRate: 0 } } },
]) {
  const classify = 'classification' in policy ? async () => policy.classification : undefined;
  const route = await routeModel({ models, classify, ...policy }, 'stock', policy);
  const turn = new Turn(4, '[]');
  try {
    let request = JSON.parse(turn.step(JSON.stringify({ value: policy })));
    for (let i = 0; i < 4; i++) {
      assert.equal(request.generate.tier, route.modelForAttempt(i), JSON.stringify(policy));
      turn.step('{"value":{"text":"12"}}');
      request = JSON.parse(turn.step('{"value":"retry"}'));
    }
  } finally {
    turn.free();
  }
}

// Replay safe transport failures against Core. Both attempts consume a step.
for (const [reason, retryAfterMs, replaySafe] of [
  ['transient', 0, true], ['rate_limit', 0, true], ['rate_limit', undefined, true],
  ['rate_limit', 1001, true], ['authentication', 0, true], ['transient', 0, false],
]) {
  const gate = generationGate(3, () => true);
  await gate.run(async () => ({ status: 'unavailable', reason, retryAfterMs }), () => false, replaySafe);
  const turn = new Turn(3, '[]');
  try {
    let request = JSON.parse(turn.step('{"value":null}'));
    let attempts = 0;
    while (request.generate) {
      attempts++;
      const failure = { reason, retryAfterMs, replaySafe };
      request = JSON.parse(turn.step(JSON.stringify({ value: null, failure, tokens: 1 })));
    }
    assert.equal(attempts, 3 - gate.remaining);
    assert.equal(request.totalTokens, attempts);
    assert.equal(request.stop, 'unavailable');
  } finally {
    turn.free();
  }
}

const stock = { name: 'stock', kind: 'read', fields: { sku: 'string' } };
for (const result of [
  12, 'x'.repeat(189), 'x'.repeat(190), ['赤'.repeat(300)],
  { count: 12, active: true, short: '🍷'.repeat(32), long: '🍷'.repeat(33), rows: ['red'.repeat(500)] },
]) {
  const turn = new Turn(3, JSON.stringify([stock]));
  try {
    const step = (value, failure) => JSON.parse(turn.step(JSON.stringify({ value, failure })));
    step(null);
    step({ calls: [{ name: 'stock', args: { sku: 'red' } }] });
    step('accept');
    step([result]);
    const retry = step(null, { reason: 'context_length_exceeded', replaySafe: true, results: [[result]] });
    const expected = compactResult(result);
    if (expected) assert.deepEqual(retry.generate.reduced, [[expected]]);
    else assert.equal(retry.stop, 'unavailable');
  } finally {
    turn.free();
  }
}

// A malformed second call must not send the first one to review.
const batch = new Turn(2, JSON.stringify([stock]));
try {
  batch.step('{"value":null}');
  const calls = ['red', 42].map(sku => ({ name: 'stock', args: { sku } }));
  assert.throws(() => batch.step(JSON.stringify({ value: { calls } })), /invalid arguments/);
} finally {
  batch.free();
}

const node = await Promise.all(cases.map(replay));
const python = JSON.parse(execFileSync('.venv/bin/python', ['-I', 'host.py'], { input: JSON.stringify(cases) }));
assert.deepEqual(python, node);
for (const [i, { totalTokens, evidence, ...trace }] of node.entries()) {
  assert.equal(totalTokens, cases[i].tokens.sdk, cases[i].question);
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
