import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [version, ...extra] = process.argv.slice(2);
const core = JSON.parse(readFileSync('packages/core/package.json', 'utf8'));
if (extra.length || version !== core.version || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Use npm run release -- X.Y.Z with the stable version in packages/core/package.json');
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error('Release from a clean checkout.');
const commit = git('rev-parse', 'HEAD');
if (git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0] !== commit) {
  throw new Error('Check out the reviewed main commit before releasing.');
}
execFileSync('gh', [
  'workflow', 'run', 'release.yml', '--ref', 'main',
  '-f', 'version=' + version, '-f', 'commit=' + commit,
], { stdio: 'inherit' });
