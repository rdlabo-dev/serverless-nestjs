// Measure startup from process launch to the first generation request.
// The remainder of each turn must still complete with exactly one approved read.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { baseline, referenceSha256, sha256 as digest } from './reference.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

if (process.argv.length !== 3) throw Error('Usage: node eval/turn/cold-start.mjs <pack directory>');
const root = resolve(process.argv[2]);
const workerd = fileURLToPath(new URL('../../node_modules/.bin/workerd', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json')));
const source = readFileSync(new URL('packed-read.mjs', import.meta.url), 'utf8');
const rounds = 30;
const limitMs = 50;

async function prepare(engine, host) {
  const cwd = join(root, engine);
  const rust = engine === 'rust';
  const node = host === 'node';
  const local = createRequire(join(cwd, 'package.json'));
  const variant = manifest[engine];
  assert.equal(digest(readFileSync(join(cwd, 'packs', variant.core.filename))), variant.core.sha256);
  assert.throws(() => local.resolve('ai'), { code: 'MODULE_NOT_FOUND' });
  if (rust) {
    const bytes = readFileSync(local.resolve('@agent-inside/core/turn-probe.wasm'));
    assert.equal(digest(bytes), variant.wasm.sha256);
    writeFileSync(join(cwd, 'turn.wasm'), bytes);
  } else {
    assert.throws(() => local.resolve('@agent-inside/core/turn-probe'), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    });
  }
  const binding = rust
    ? `
    import { initSync } from '@agent-inside/core/turn-probe';
    import { direct } from '@agent-inside/core/workers-binding';
    ${
      node
        ? "import { readFileSync } from 'node:fs'; const wasm = readFileSync('turn.wasm');"
        : "import wasm from './turn.wasm';"
    }
    initSync({ module: wasm });
    const run = (options, question) => direct({ ...options, question, signal: new AbortController().signal });
  `
    : `
    import { createAgent } from '@agent-inside/core';
    const run = (options, question) => createAgent(options).run(question);
  `;
  const main = node ? 'await lookup(run);' : 'export default { test() { return lookup(run); } };';
  const { metafile } = await build({
    absWorkingDir: cwd,
    stdin: { contents: source + binding + main, resolveDir: cwd },
    bundle: true,
    format: 'esm',
    platform: node ? 'node' : 'neutral',
    outfile: host + '.mjs',
    external: ['*.wasm'],
    metafile: true,
  });
  for (const file of Object.keys(metafile.inputs))
    assert.ok(file === '<stdin>' || file.startsWith('node_modules/'), 'External input: ' + file);
  if (!node)
    writeFileSync(
      join(cwd, 'probe.capnp'),
      `
    using Workerd = import "/workerd/workerd.capnp";
    const config :Workerd.Config = (services = [(name = "main", worker = (
      compatibilityDate = "2026-06-01", modules = [
        (name = "workerd.mjs", esModule = embed "workerd.mjs")
        ${rust ? ', (name = "turn.wasm", wasm = embed "turn.wasm")' : ''}
      ]
    ))]);
  `,
    );
  return () => measure(cwd, node ? process.execPath : workerd, node ? ['node.mjs'] : ['test', 'probe.capnp']);
}

function measure(cwd, program, args) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(program, args, { cwd, env: { PATH: '' }, timeout: 15000 });
    let elapsed,
      log = '';
    child.on('error', reject);
    child.stdout.resume();
    child.stderr.on('data', data => {
      log += data;
      if (elapsed === undefined && log.includes('first-generation')) elapsed = performance.now() - start;
    });
    child.on('close', code => {
      if (code !== 0 || elapsed === undefined || !log.includes('verified-stock')) reject(Error(log || 'Missing turn'));
      else resolve(elapsed);
    });
  });
}

const report = {
  status: 'hold',
  rounds,
  limitMs,
  nodeVersion: process.version,
  workerdVersion: execFileSync(workerd, ['--version'], { encoding: 'utf8' }).trim(),
  manifestSha256: digest(readFileSync(join(root, 'manifest.json'))),
  hosts: {},
};
function save() {
  return writeFileSync(join(root, 'startup.json'), JSON.stringify(report, null, 2) + '\n');
}
save();
assert.equal(manifest.node, process.version, 'Use the same Node version for packing and measuring');
assert.equal(manifest.baseline, baseline);
assert.equal(manifest.referenceSha256, referenceSha256);
assert.notEqual(manifest.ts.core.sha256, manifest.rust.core.sha256);
assert.ok(manifest.packedIncreaseBytes <= manifest.limits.packedIncreaseBytes);
assert.ok(manifest.rust.wasm.bytes <= manifest.limits.wasmBytes);
for (const host of ['node', 'workerd']) {
  const launch = { ts: await prepare('ts', host), rust: await prepare('rust', host) };
  const samples = { ts: [], rust: [] };
  report.hosts[host] = { samples };
  for (let i = 0; i < rounds; i++) {
    for (const engine of i % 2 ? ['rust', 'ts'] : ['ts', 'rust']) samples[engine].push(await launch[engine]());
    save();
  }
  const p95 = times => times.toSorted((a, b) => a - b)[Math.ceil(rounds * 0.95) - 1];
  const tsMs = p95(samples.ts),
    rustMs = p95(samples.rust);
  Object.assign(report.hosts[host], { tsMs, rustMs, increaseMs: rustMs - tsMs });
  console.log(host, { tsMs, rustMs, increaseMs: rustMs - tsMs });
}
report.status = Object.values(report.hosts).every(h => h.increaseMs <= limitMs) ? 'pass' : 'fail';
save();
assert.equal(report.status, 'pass', 'Cold start exceeds the agreed p95 increase');
