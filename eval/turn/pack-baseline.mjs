// Build each source revision in isolation. Never modify the publishable workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { baseline, checkReference, referenceSha256, sha256 } from './reference.mjs';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage } from '../../scripts/packages.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const limits = { packedIncreaseBytes: 300 * 1024, wasmBytes: 600 * 1024 };
function run(cwd, command, args) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}
function read(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function write(path, data) {
  return writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
}
function digest(path) {
  const data = readFileSync(path);
  return { bytes: data.length, sha256: sha256(data) };
}

function addBinding(source) {
  const runtime = join(source, 'runtime');
  run(runtime, 'cargo', [
    'build',
    '--locked',
    '--release',
    '--target',
    'wasm32-unknown-unknown',
    '--target-dir',
    'target',
  ]);
  run(runtime, 'wasm-bindgen', [
    'target/wasm32-unknown-unknown/release/turn_probe.wasm',
    '--target',
    'web',
    '--out-dir',
    'dist',
  ]);
  const core = join(source, 'sdk/typescript/core');
  const path = join(core, 'package.json');
  const pkg = read(path);
  pkg.private = true;
  pkg.exports['./turn-probe'] = { types: './dist/turn_probe.d.ts', default: './dist/turn_probe.js' };
  pkg.exports['./turn-probe.wasm'] = {
    types: './dist/turn_probe_bg.wasm.d.ts',
    default: './dist/turn_probe_bg.wasm',
  };
  pkg.exports['./workers-binding'] = {
    types: './dist/workers-binding.d.mts',
    default: './dist/workers-binding.mjs',
  };
  write(path, pkg);
  for (const file of ['workers-binding.mjs', 'worker-action.mjs', 'worker-schema.mjs']) {
    const worker = readFileSync(join(source, 'eval/turn', file), 'utf8')
      .replaceAll("'../../sdk/typescript/core/dist/", "'./")
      .replaceAll("'./dist/", "'./");
    writeFileSync(join(core, 'dist', file), worker);
  }
  for (const file of ['turn_probe.js', 'turn_probe.d.ts', 'turn_probe_bg.wasm', 'turn_probe_bg.wasm.d.ts'])
    copyFileSync(join(runtime, 'dist', file), join(core, 'dist', file));
  run(core, process.execPath, [
    join(source, 'node_modules/typescript/bin/tsc'),
    '--allowJs',
    '--declaration',
    '--emitDeclarationOnly',
    '--module',
    'nodenext',
    '--target',
    'es2022',
    '--skipLibCheck',
    'dist/workers-binding.mjs',
  ]);
}

function verify(source, cwd, rust) {
  const imports = [
    "import { createAgent } from '@agent-inside/core'; void createAgent;",
    "import { workersProvider } from '@agent-inside/core/cloudflare'; void workersProvider;",
    "import { createMcpServer } from '@agent-inside/mcp'; void createMcpServer;",
  ];
  if (rust)
    imports.push(
      "import { Turn, initSync } from '@agent-inside/core/turn-probe'; void Turn; void initSync;",
      "import { direct } from '@agent-inside/core/workers-binding'; void direct;",
    );
  const code = imports.join('\n');
  writeFileSync(join(cwd, 'imports.mts'), code);
  run(cwd, process.execPath, [
    join(source, 'node_modules/typescript/bin/tsc'),
    '--strict',
    '--module',
    'nodenext',
    '--target',
    'es2022',
    '--noEmit',
    'imports.mts',
    '--pretty',
    'false',
  ]);
  const smoke = rust
    ? `
    import { readFileSync } from 'node:fs';
    const url = new URL(import.meta.resolve('@agent-inside/core/turn-probe.wasm'));
    initSync({ module: readFileSync(url) });
    const turn = new Turn(1, '[]');
    try {
      assert.ok(JSON.parse(turn.step('{"value":null}')).generate);
    } finally {
      turn.free();
    }
  `
    : '';
  run(cwd, process.execPath, [
    '--input-type=module',
    '-e',
    code +
      `
    import assert from 'node:assert/strict';
    for (const name of ['ai', '@openrouter/sdk', '@openrouter/ai-sdk-provider', '@nestjs/common'])
      assert.throws(() => import.meta.resolve(name), {code: 'ERR_MODULE_NOT_FOUND'});
  ` +
      smoke,
  ]);
}

function build(out, variant, revision) {
  const rust = variant === 'rust';
  const source = mkdtempSync(join(tmpdir(), 'turn-source-'));
  const cwd = join(out, variant);
  const packs = join(cwd, 'packs');
  mkdirSync(packs, { recursive: true });
  try {
    console.log('Building', variant, revision);
    const archive = join(source, 'source.tar');
    run(root, 'git', ['archive', '--format=tar', '--output', archive, revision]);
    run(source, 'tar', ['-xf', archive]);
    // The root prepare script compiles the workspaces.
    run(source, 'npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund']);
    // Verify the checked-in public declarations before adding private probe exports.
    run(source, 'npm', ['run', 'api:check']);
    if (rust) addBinding(source);
    else
      checkReference(
        JSON.parse(
          run(source, process.execPath, [
            '--input-type=module',
            '-e',
            "import { reference } from './runtime/turn/baseline.mjs'; console.log(JSON.stringify(reference))",
          ]),
        ),
      );
    const packed = JSON.parse(
      run(source, 'npm', [
        'pack',
        '-w',
        '@agent-inside/core',
        '-w',
        '@agent-inside/mcp',
        '--ignore-scripts',
        '--json',
        '--pack-destination',
        packs,
      ]),
    );
    assert.deepEqual(packed.map(pkg => pkg.name).sort(), ['@agent-inside/core', '@agent-inside/mcp']);
    const apiDir = join(source, 'test/api');
    const summary = {
      locks: {
        npm: digest(join(source, 'package-lock.json')),
        cargo: digest(join(source, rust ? 'runtime/Cargo.lock' : 'runtime/turn/Cargo.lock')),
      },
      api: Object.fromEntries(
        readdirSync(apiDir)
          .sort()
          .map(file => [file, digest(join(apiDir, file))]),
      ),
    };
    const core = packed.find(pkg => pkg.name === '@agent-inside/core');
    const peers = ['zod', '@types/node'].map(
      name => name + '@' + read(join(source, 'node_modules', name, 'package.json')).version,
    );
    write(join(cwd, 'package.json'), { private: true, type: 'module' });
    run(cwd, 'npm', [
      'install',
      '--prefer-offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      ...packed.map(pkg => './packs/' + pkg.filename),
      ...peers,
    ]);
    const lock = join(cwd, 'package-lock.json');
    summary.locks.consumer = digest(lock);
    for (const path of Object.keys(read(lock).packages))
      assert.ok(!/(^|\/)node_modules\/ai$/.test(path), 'Unexpected AI SDK dependency');
    for (const pkg of packed) {
      checkPackage(pkg, cwd, core.version);
      summary[pkg.name.split('/')[1]] = {
        filename: pkg.filename,
        version: pkg.version,
        unpackedBytes: pkg.unpackedSize,
        ...digest(join(packs, pkg.filename)),
      };
    }
    if (rust) {
      const wasm = 'node_modules/@agent-inside/core/dist/turn_probe_bg.wasm';
      summary.wasm = digest(join(cwd, wasm));
      assert.deepEqual(summary.wasm, digest(join(source, 'runtime/dist/turn_probe_bg.wasm')));
    }
    verify(source, cwd, rust);
    return summary;
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
}

if (process.argv.length !== 3) throw Error('Usage: node eval/turn/pack-baseline.mjs <empty directory>');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
assert.equal(readdirSync(out).length, 0, 'Expected an empty output directory');
try {
  run(root, 'git', ['cat-file', '-e', baseline + '^{commit}']);
} catch {
  throw Error('Missing baseline ' + baseline + '. Fetch full Git history before packing.');
}
const candidate = run(root, 'git', ['rev-parse', 'HEAD']);
const ts = build(out, 'ts', baseline);
const rust = build(out, 'rust', candidate);
const packedIncreaseBytes = rust.core.bytes - ts.core.bytes;
write(join(out, 'manifest.json'), {
  baseline,
  referenceSha256,
  candidate,
  node: process.version,
  npm: run(root, 'npm', ['--version']),
  limits,
  packedIncreaseBytes,
  ts,
  rust,
});
assert.ok(packedIncreaseBytes <= limits.packedIncreaseBytes, 'Core packed increase exceeds 300 KiB');
assert.ok(rust.wasm.bytes <= limits.wasmBytes, 'Wasm exceeds 600 KiB');
