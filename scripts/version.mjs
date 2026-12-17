import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version) || !readFileSync('CHANGELOG.md', 'utf8').split('\n').includes('## ' + version)) {
  throw new Error('Add release notes for the stable version before tagging.');
}

const project = 'sdk/python/pyproject.toml';
const metadata = readFileSync(project, 'utf8');
const field = /^version = "\d+\.\d+\.\d+"$/gm;
if (metadata.match(field)?.length !== 1) throw new Error('Expected one Python distribution version.');
writeFileSync(project, metadata.replace(field, `version = "${version}"`));

// The tagged guides and PyPI description must install the wheel built from this commit.
const pythonGuides = ['README.md', 'docs/python/README.md', 'sdk/python/README.md'];
const minimum = metadata.match(/^requires-python = ">=([0-9.]+)"$/m)[1];
const previous = metadata.match(/^version = "([^"]+)"$/m)[1];
for (const file of pythonGuides) {
  const source = readFileSync(file, 'utf8');
  const command = 'agent-inside[chat]==' + previous;
  if (!source.includes(command)) throw new Error('Check the Python installation command in ' + file);
  writeFileSync(file, source.replace(command, 'agent-inside[chat]==' + version)
    .replace('https://pypi.org/project/agent-inside/' + previous + '/', 'https://pypi.org/project/agent-inside/' + version + '/')
    .replaceAll('agent-inside==' + previous, 'agent-inside==' + version)
    .replace(/CPython \d+\.\d+\+?(?= (?:on Linux|environment|for the published))/g, 'CPython ' + minimum + '+')
    .replace(previous + ' wheel', version + ' wheel'));
}

const files = globSync('sdk/typescript/*/package.json');
for (const file of files) {
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  pkg.version = version;
  if (pkg.peerDependencies?.['@agent-inside/core']) pkg.peerDependencies['@agent-inside/core'] = version;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'inherit' });
execFileSync('git', ['add', project, ...pythonGuides, ...files, 'package-lock.json']);
