import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

function run(file, args = [], input = '', env = {}) {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `globalThis.fetch = () => { throw new Error('Unexpected network request'); };
     await import('./examples/${file}.mjs');`,
      file,
      ...args,
    ],
    { cwd: new URL('../../../', import.meta.url), input, encoding: 'utf8', env },
  );
}

test('the offline example and playground read the selected SKU without credentials', () => {
  const example = run('example', ['blue']);
  assert.equal(example.status, 0, example.stderr);
  assert.equal(example.stdout.trim(), 'blue: 8 bottles');
  const cli = run('playground', [], 'red\nblue\n/new\n/exit\nred\n', {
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
    const cli = run('playground', [mode]);
    assert.notEqual(cli.status, 0);
    assert.ok(cli.stderr.includes('Set ' + key));
  }
});

test('shared mode rejects ambiguous paid and offline options before connecting', () => {
  for (const flags of [['--shared', '--vercel', 'shortage'], ['--vercel', '--openrouter'], ['--shared', '--typo']]) {
    const cli = run('playground', flags);
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /Use .*offline/);
  }
  for (const flags of [['--shared', '--vercel'], ['--vercel', '--shared']])
    assert.match(run('playground', flags).stderr, /Set AI_GATEWAY_API_KEY/);
});
