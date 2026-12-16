import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';

export function pendingWheels(version, local, urls) {
  const prefix = 'agent_inside-' + version + '-cp312-cp312-';
  const names = [...local.keys()];
  const platforms = names.map(name => name.startsWith(prefix) ? name.slice(prefix.length) : '');
  if (names.length !== 2 ||
      !platforms.some(tag => /^(manylinux2014_x86_64\.)?manylinux_2_17_x86_64(\.manylinux2014_x86_64)?\.whl$/.test(tag)) ||
      !platforms.some(tag => /^macosx_\d+_\d+_arm64\.whl$/.test(tag))) {
    throw new Error('Expected the tested Linux and macOS wheels for ' + version);
  }
  const missing = new Set(names);
  for (const { filename, digests, yanked } of urls) {
    if (yanked || !missing.delete(filename) || local.get(filename) !== digests.sha256) {
      throw new Error('Conflicting PyPI file: ' + filename);
    }
  }
  return [...missing];
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync('package.json'));
  const local = new Map(readdirSync('wheels').map(name => [
    name, createHash('sha256').update(readFileSync('wheels/' + name)).digest('hex'),
  ]));
  const response = await fetch('https://pypi.org/pypi/agent-inside/' + version + '/json', {
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok && response.status !== 404) throw new Error('PyPI status ' + response.status);
  const urls = response.ok ? (await response.json()).urls : [];
  const missing = pendingWheels(version, local, urls);
  for (const [name, hash] of local) console.log(hash, name);
  if (process.argv.includes('--published')) {
    if (missing.length) throw new Error('Missing on PyPI: ' + missing.join(', '));
  } else if (process.argv.includes('--stage')) {
    mkdirSync('dist');
    for (const name of missing) copyFileSync('wheels/' + name, 'dist/' + name);
    console.log('pending=' + missing.length);
  }
}
