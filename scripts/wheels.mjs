import { execFileSync } from 'node:child_process';
import { checkDocs } from './package-docs.mjs';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';

export function pendingWheels(version, local, urls) {
  const prefix = 'agent_inside-' + version + '-cp312-abi3-';
  const names = [...local.keys()];
  const platforms = names.map(name => (name.startsWith(prefix) ? name.slice(prefix.length) : ''));
  if (
    names.length !== 4 ||
    !platforms.some(tag =>
      /^(manylinux2014_x86_64\.)?manylinux_2_17_x86_64(\.manylinux2014_x86_64)?\.whl$/.test(tag),
    ) ||
    !platforms.some(tag =>
      /^(manylinux2014_aarch64\.)?manylinux_2_17_aarch64(\.manylinux2014_aarch64)?\.whl$/.test(tag),
    ) ||
    !platforms.some(tag => /^macosx_\d+_\d+_arm64\.whl$/.test(tag)) ||
    !platforms.some(tag => /^win_amd64\.whl$/.test(tag))
  ) {
    throw new Error('Expected the tested Linux (x86_64, aarch64), macOS and Windows wheels for ' + version);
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
  const local = new Map(
    readdirSync('wheels').map(name => [
      name,
      createHash('sha256')
        .update(readFileSync('wheels/' + name))
        .digest('hex'),
    ]),
  );
  for (const name of local.keys()) {
    const metadata = execFileSync('unzip', ['-p', 'wheels/' + name, '*.dist-info/METADATA'], {
      encoding: 'utf8',
    });
    const [headers, ...description] = metadata.split(/\r?\n\r?\n/);
    checkDocs(headers.match(/^Project-URL: Documentation, .+$/im)?.[0] ?? '', version);
    checkDocs(description.join('\n'), version);
  }
  if (process.argv.includes('--check-docs')) process.exit(0);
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
