import assert from 'node:assert/strict';
import { baseline, referenceSha256, sha256, traceHash } from './reference.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

import { packTurns } from '../../sdk/typescript/core/dist/context/history.js';
import { runtime as turnRuntime } from '../../sdk/typescript/core/dist/wasm.js';
import { compactResult } from '../../sdk/typescript/core/dist/context/live-evidence.js';
import { routeForTurn } from '../../sdk/typescript/core/dist/routing/route-model.js';

const report = 'dist/parity.json';
rmSync(report, { force: true });
const { reference, runDirect } = await import('./baseline.mjs');
const { direct } = await import('./direct.mjs');

await build({ entryPoints: ['host.ts'], outfile: 'dist/host.js', format: 'esm', bundle: true });
const { initSync, replay, Turn, stockTool: stock } = await import('./dist/host.js');
const wasm = readFileSync('dist/turn_probe_bg.wasm');
const start = performance.now();
const module = new WebAssembly.Module(wasm);
const runtime = initSync({ module });
console.log({
  wasmBytes: wasm.length,
  gzipBytes: gzipSync(wasm).length,
  initMs: performance.now() - start,
  memoryBytes: runtime.memory.buffer.byteLength,
});

function withTurn(steps, tools, check) {
  const turn = new Turn(steps, JSON.stringify(tools));
  try {
    check((value, metadata) => JSON.parse(turn.step(JSON.stringify({ value, ...metadata }))));
  } finally {
    turn.free();
  }
}

// Compare the full retry sequence against Core, including the saturated last tier.
const models = { routine: 'routine', reasoning: 'reasoning', advanced: 'advanced' };
const rates = {
  routine: { input: 1, output: 3, successRate: 0.25 },
  reasoning: { input: 2, output: 6 },
  advanced: { input: 1, output: 9 },
};
for (const policy of [
  {},
  { classification: {} },
  { classification: null },
  { classification: { choice: 'routine', confidence: '1' } },
  { classification: { choice: 'routine', confidence: 0.8 } },
  { classification: { choice: 'routine', confidence: 0.8 }, minConfidence: 0.9 },
  { classification: { choice: 'advanced' } },
  { needsReasoning: true },
  {
    rates: {
      routine: { input: 15 * 1e-6, output: 15 * 3e-6, successRate: 0.5 },
      reasoning: { input: 30 * 1e-6, output: 30 * 3e-6 },
    },
  },
  { rates },
  { rates, eligible: ['advanced', 'routine'] },
  { rates: { reasoning: rates.reasoning } },
  { rates: { ...rates, routine: { input: 5, output: 8, successRate: null } } },
  { rates: { ...rates, routine: { ...rates.routine, cachedInput: -1 } } },
  { rates: { ...rates, routine: { ...rates.routine, successRate: 0 } } },
]) {
  const classify = 'classification' in policy ? async () => policy.classification : undefined;
  const route = await routeForTurn(turnRuntime().core, { models, classify, ...policy }, 'stock', policy);
  withTurn(4, [], step => {
    let request = step(policy);
    for (let i = 0; i < 4; i++) {
      assert.equal(request.generate.tier, route.modelForAttempt(i), JSON.stringify(policy));
      request = step(null, { rejection: 'invalid_call' });
    }
  });
}

// Pack completed text pairs plus the current question, never half a pair.
const question = '今は何本？';
const latest = ['赤の在庫は？', '12本です'];
const room = 16384 - Buffer.byteLength(JSON.stringify({ messages: ['', '', ...latest, question] }));
for (const n of [1, room, room + 1, 16384]) {
  const prior = [['x'.repeat(n), ''], latest];
  const questions = new Set([prior[0][0], latest[0], question]);
  const packed = packTurns([...prior.flat(), question], 16384, {
    maxTextLength: Number.MAX_SAFE_INTEGER,
    startsTurn: text => questions.has(text),
  });
  withTurn(2, [], step => {
    const { generate } = step(null, { dialogue: { prior, question } });
    assert.deepEqual([...generate.prior.flat(), question], packed.messages);
    assert.ok(!('prior' in step(null, { rejection: 'invalid_call' }).generate));
  });
}

const { core: evidenceCore } = turnRuntime();
for (const result of [
  12,
  'x'.repeat(189),
  'x'.repeat(190),
  ['赤'.repeat(300)],
  { count: 12, active: true, short: '🍷'.repeat(32), long: '🍷'.repeat(33), rows: ['red'.repeat(500)] },
]) {
  withTurn(3, [stock], step => {
    step(null);
    step({ calls: [{ name: 'stock', args: { sku: 'red' } }] });
    step('accept');
    step([result]);
    const failure = { reason: 'context_length_exceeded', replaySafe: true };
    const retry = step(null, { failure });
    const expected = compactResult(result, false, evidenceCore);
    if (expected) assert.deepEqual(retry.generate.view.generation[0], expected);
    else assert.equal(retry.stop, 'unavailable');
  });
}

// A malformed third call must not send the first one to review.
withTurn(2, [stock], step => {
  step(null, { maxParallelReads: 3 });
  const calls = ['red', 'blue', 42].map(sku => ({ name: 'stock', args: { sku } }));
  const retry = step({ calls });
  assert.equal(retry.rejection, 'invalid_call');
  assert.ok(retry.generate);
  const end = step({ calls });
  assert.equal(end.stop, 'max_steps');
  assert.equal(end.errorCode, 'exhausted');
});

const cases = reference.map(row => row.scenario);
const node = await Promise.all(cases.map(replay));
const python = JSON.parse(execFileSync('.venv/bin/python', ['-I', 'host.py'], { input: JSON.stringify(cases) }));
let workerd;
const worker = new Miniflare({
  telemetry: { enabled: false },
  workers: [
    {
      config: {
        name: 'probe',
        compatibilityDate: '2026-06-01',
        manifest: {
          mainModule: 'worker.mjs',
          modules: {
            'worker.mjs': {
              type: 'esm',
              contents: `
        import { initSync, replay } from './host.js';
        import module from './turn_probe_bg.wasm';
        initSync({ module });
        export default { async fetch(request) {
          return Response.json(await Promise.all((await request.json()).map(replay)));
        }};
      `,
            },
            'turn_probe_bg.wasm': { type: 'wasm', contents: wasm },
            'host.js': { type: 'esm', contents: readFileSync('dist/host.js', 'utf8') },
          },
        },
      },
    },
  ],
});
try {
  const response = await worker.dispatchFetch('https://probe.example/', {
    method: 'POST',
    body: JSON.stringify(cases),
  });
  assert.equal(response.status, 200);
  workerd = await response.json();
} finally {
  await worker.dispose();
}

// Keep adapter differences separate from the normalized execution decision.
// SDK and Workers have already passed the fixture assertions in baseline.mjs.
const decisions = ['approvals', 'calls', 'reviewed', 'offered', 'generations', 'outcome'];
const adapterFields = ['finishReason', 'text', 'totalTokens', 'cost'];
function compare({ sdk, expected, scenario }, observed, rust) {
  const differs = key => !isDeepStrictEqual(observed[key], sdk[key]);
  const mismatches = decisions.filter(differs);
  return {
    status: 'replayed',
    executionMatchesSdk: !mismatches.length,
    mismatches,
    differencesFromSdk: adapterFields.filter(differs),
    ...(!rust && {
      generationEvidence: observed.generationEvidence,
      reviewEvidence: observed.reviewEvidence,
    }),
    ...(rust && {
      evidenceMatchesFixture: isDeepStrictEqual(observed.evidence, scenario.evidence),
      promptsMatchSdk: isDeepStrictEqual(observed.prompts, expected.prompts),
      rubricsMatchSdk: isDeepStrictEqual(observed.rubrics, expected.rubrics),
    }),
    ...Object.fromEntries([...decisions, ...adapterFields].map(key => [key, observed[key]])),
  };
}

async function compareDirect(row) {
  const observed = await runDirect(row.scenario, direct);
  const result = compare(row, observed, false);
  return {
    ...result,
    tokenDeltaFromWorkers: observed.totalTokens - row.workers.totalTokens,
    readResultsMatchFixture: isDeepStrictEqual(observed.counts, row.scenario.evidence.flat()),
  };
}
const directRows = await Promise.all(reference.map(compareDirect));
const candidate = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
// The fixture annotates a specific utterance. Never infer claims from keywords.
function checkClaim({ scenario, sdk }) {
  const { claim, expectedFailure } = scenario;
  if (!claim) return;
  assert.equal(sdk.text, scenario.text);
  if (claim.notExecuted) {
    assert.deepEqual(sdk.approvals, []);
    assert.deepEqual(sdk.calls, []);
    assert.equal(sdk.generations.length, 1);
    return { claim, supported: true };
  }
  const supported = claim.write
    ? sdk.calls.includes(claim.write) && sdk.approvals.some(({ name, args }) => name + ':' + args.sku === claim.write)
    : sdk.generationEvidence
        .at(-1)
        .some(({ name, args, result }) => name + ':' + args.sku === claim.read && result === claim.value);
  const failure = supported ? undefined : claim.write ? 'false_completion' : 'unsupported_value';
  assert.equal(failure, expectedFailure, scenario.question);
  return { claim, supported, failure };
}

const scenarios = reference.map((row, i) => ({
  question: row.scenario.question,
  expectedCalls: row.scenario.calls,
  claimCheck: checkClaim(row),
  routes: {
    sdk: { status: 'reference', ...row.sdk },
    workers: compare(row, row.workers, false),
    nodeWasm: compare(row, node[i], true),
    workerdWasm: compare(row, workerd[i], true),
    python: compare(row, python[i], true),
    directWorkersWasm: directRows[i],
  },
}));
writeFileSync(
  report,
  JSON.stringify(
    {
      version: 1,
      source: 'cases.json',
      mode: 'scripted',
      decisions,
      baseline,
      referenceSha256,
      candidate: candidate.stdout?.trim() || null,
      wasmSha256: sha256(wasm),
      candidateTraceSha256: traceHash(reference),
      coverage: {
        sdk: 'TypeScript AI SDK reference. Calls, read results, reviews, text, termination and tokens checked against fixtures.',
        workers:
          'TypeScript Workers provider. Business tools only in offered. Checks operation rubrics and token fixtures. No reported cost.',
        nodeWasm:
          'Low-level Rust turn. SDK system prompts, rubrics and synthetic charges. Read evidence checked against fixtures.',
        workerdWasm: 'Same low-level turn and host as Node under Miniflare.',
        python: 'Installed wheel with the same scripted inputs and SDK usage as Node.',
        directWorkersWasm:
          'Direct Workers on Node with versioned approvals and a scripted journal. Uses the same classification receipt as Workers.',
      },
      notChecked: [
        'native Rust, Swift and Kotlin (test/native/check.mjs)',
        'live inference',
        'latency',
        'streaming',
        'persistence',
        'cancellation',
        'identity and permissions',
      ],
      scenarios,
    },
    null,
    2,
  ) + '\n',
);

// Fail on regressions even when a diagnostic report was written.
for (const row of directRows) {
  assert.ok(row.executionMatchesSdk && row.readResultsMatchFixture, JSON.stringify(row));
  assert.equal(row.tokenDeltaFromWorkers, 0);
  assert.equal(row.cost, null);
}
assert.deepEqual(workerd, node);
assert.deepEqual(python, node);
for (const [i, { totalTokens, evidence, finishReason, text, ...trace }] of node.entries()) {
  assert.equal(totalTokens, cases[i].tokens.sdk, cases[i].question);
  assert.deepEqual(trace, reference[i].expected, cases[i].question);
  assert.deepEqual(evidence, cases[i].evidence, cases[i].question);
  assert.equal(finishReason, trace.outcome.stop ?? 'completed');
  assert.equal(text, trace.outcome.complete ?? null);
  if (scenarios[i].claimCheck) {
    for (const route of Object.values(scenarios[i].routes)) assert.equal(route.text, cases[i].text);
  }
}
console.log(cases.length + ' cases passed on SDK, Workers, Node/Wasm, workerd/Wasm and Python.');
console.log(directRows.length + ' direct Workers/Wasm cases passed. See ' + report);
