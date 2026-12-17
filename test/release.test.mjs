import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pendingWheels } from '../scripts/wheels.mjs';

test('the Python distribution tracks the npm release version', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const metadata = readFileSync(new URL('../sdk/python/pyproject.toml', import.meta.url), 'utf8');
  assert.match(metadata, /^name = "agent-inside"$/m);
  assert.equal(metadata.match(/^version = "([^"]+)"$/m)?.[1], version);
});

const linux = 'agent_inside-0.2.0-cp314-abi3-manylinux2014_x86_64.manylinux_2_17_x86_64.whl';
const mac = 'agent_inside-0.2.0-cp314-abi3-macosx_11_0_arm64.whl';
const local = new Map([[linux, 'first'], [mac, 'second']]);
const uploaded = (filename, sha256) => ({ filename, digests: { sha256 } });

test('resume only missing wheels after a partial upload', () => {
  assert.deepEqual(pendingWheels('0.2.0', local, []), [linux, mac]);
  const urls = [uploaded(mac, 'second')];
  assert.deepEqual(pendingWheels('0.2.0', local, urls), [linux]);
  assert.deepEqual(pendingWheels('0.2.0', local, [...urls, uploaded(linux, 'first')]), []);
});

test('stop on wrong versions, missing platforms or conflicting registry files', () => {
  assert.throws(() => pendingWheels('0.2.1', local, []));
  assert.throws(() => pendingWheels('0.2.0', new Map([[linux, 'first']]), []));
  assert.throws(() => pendingWheels('0.2.0', local, [uploaded(mac, 'changed')]));
  assert.throws(() => pendingWheels('0.2.0', local, [uploaded('other', 'first')]));
  assert.throws(() => pendingWheels('0.2.0', local, [{...uploaded(mac, 'second'), yanked: true}]));
});

test('release pushes aligned versions and an annotated tag only from synchronized main', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'checkout');
  const remote = join(dir, 'origin.git');
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1', npm_config_offline: 'true' };
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args) => run('git', ...args);
  const release = () => run(process.execPath, 'scripts/release.mjs', 'minor');
  const manifests = globSync('sdk/typescript/*/package.json');
  for (const path of ['package.json', 'package-lock.json', 'scripts/version.mjs', 'scripts/release.mjs',
    'README.md', 'docs/python/README.md', 'sdk/python/README.md', 'sdk/python/pyproject.toml', ...manifests])
    cpSync(path, join(cwd, path));
  const [major, minor] = JSON.parse(readFileSync('package.json')).version.split('.');
  const version = major + '.' + (Number(minor) + 1) + '.0';
  const tag = 'v' + version;
  writeFileSync(join(cwd, 'CHANGELOG.md'), '## ' + version + '\n\nTest release.\n');
  git('init', '-b', 'main');
  git('init', '--bare', remote);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('remote', 'add', 'origin', remote);
  git('add', '.');
  git('commit', '-m', 'Prepare');
  git('push', 'origin', 'main');
  const before = git('rev-parse', 'HEAD');
  git('tag', tag);
  assert.throws(release, /Sync main/);
  git('tag', '-d', tag);
  git('commit', '--allow-empty', '-m', 'Ahead');
  assert.throws(release, /Sync main/);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/main'), before + '\trefs/heads/main');
  git('push', 'origin', 'main');
  release();
  const head = git('rev-parse', 'HEAD');
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), head);
  assert.equal(git('--git-dir', remote, 'cat-file', '-t', tag), 'tag');
  assert.equal(git('--git-dir', remote, 'rev-parse', tag + '^{}'), head);
  const show = path => git('show', tag + ':' + path);
  for (const path of ['package.json', 'package-lock.json', ...manifests]) {
    const pkg = JSON.parse(show(path));
    assert.equal(pkg.version, version);
    if (pkg.peerDependencies?.['@agent-inside/core']) assert.equal(pkg.peerDependencies['@agent-inside/core'], version);
  }
  assert.ok(show('sdk/python/pyproject.toml').includes('version = "' + version + '"'));
  for (const path of ['README.md', 'docs/python/README.md', 'sdk/python/README.md'])
    assert.ok(show(path).includes('agent-inside[chat]==' + version));
  const minimum = show('sdk/python/pyproject.toml').match(/^requires-python = ">=([0-9.]+)"$/m)[1];
  assert.ok(show('README.md').includes('agent-inside==' + version));
  assert.equal(show('README.md').split('CPython ' + minimum + '+ on Linux').length - 1, 2);
  assert.ok(show('docs/python/README.md').includes('CPython ' + minimum + '+ environment'));
  assert.ok(show('sdk/python/README.md').includes('CPython ' + minimum + '+ for the published'));
  assert.ok(!show('docs/python/README.md').includes('+ or later'));
  assert.equal(git('status', '--porcelain'), '');
});
