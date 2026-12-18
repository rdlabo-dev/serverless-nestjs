import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}
const [increment, ...extra] = process.argv.slice(2);
const index = ['major', 'minor', 'patch'].indexOf(increment);
if (index < 0 || extra.length) throw new Error('Choose major, minor or patch.');
if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain'))
  throw new Error('Release from a clean main branch.');

const parts = JSON.parse(readFileSync('package.json')).version.split('.').map(Number);
const version = parts.map((n, i) => (i < index ? n : i === index ? n + 1 : 0)).join('.');
const tag = 'v' + version;
const notes = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m);
if (!notes.some(section => section.startsWith(version + '\n') && section.slice(version.length).trim()))
  throw new Error('Add release notes for ' + version + ' before tagging.');

const remote = git('ls-remote', '--refs', 'origin', 'refs/heads/main', 'refs/tags/' + tag);
if (remote !== git('rev-parse', 'HEAD') + '\trefs/heads/main' || git('tag', '--list', tag))
  throw new Error('Sync main with origin and check that ' + tag + ' is unused.');

execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts=false'], {
  stdio: 'inherit',
});
git('add', 'package.json', 'package-lock.json');
git('commit', '-m', 'chore(release): ' + tag);
git('tag', '-a', tag, '-m', tag);
git('push', '--atomic', 'origin', 'refs/heads/main', 'refs/tags/' + tag);
