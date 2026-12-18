import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

function run(args, input = '', env = {}) {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `globalThis.fetch = () => { throw new Error('Unexpected network request'); };
     await import('./examples/typescript/playground.mjs');`,
      'playground',
      ...args,
    ],
    { cwd: new URL('../../../../', import.meta.url), input, encoding: 'utf8', env },
  );
}

test('offline playground never connects with ambient credentials and resets the thread', () => {
  const cli = run([], 'red\nblue\n/new\n/exit\nred\n', {
    OPENROUTER_API_KEY: 'unused',
    AI_GATEWAY_API_KEY: 'unused',
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /Offline.*simulated/);
  assert.match(cli.stdout, /red: 12 bottles.*stock.*blue: 8 bottles.*New conversation\s*$/s);
});
test('live playground connections need explicit credentials', () => {
  for (const [mode, key] of [
    ['--vercel', 'AI_GATEWAY_API_KEY'],
    ['--openrouter', 'OPENROUTER_API_KEY'],
  ]) {
    const cli = run([mode]);
    assert.notEqual(cli.status, 0);
    assert.ok(cli.stderr.includes('Set ' + key));
  }
});

test('shared mode rejects ambiguous paid and offline options before connecting', () => {
  for (const flags of [
    ['--shared', '--vercel', 'shortage'],
    ['--vercel', '--openrouter'],
    ['--shared', '--typo'],
  ]) {
    const cli = run(flags);
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /Use .*offline/);
  }
  assert.match(run(['--shared', '--vercel']).stderr, /Set AI_GATEWAY_API_KEY/);
});
