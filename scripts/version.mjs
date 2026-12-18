import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  !readFileSync('CHANGELOG.md', 'utf8')
    .split('\n')
    .includes('## ' + version)
) {
  throw new Error('Add release notes for the stable version before tagging.');
}

const project = 'sdk/python/pyproject.toml';
const metadata = readFileSync(project, 'utf8');
const field = /^version = "\d+\.\d+\.\d+"$/gm;
if (metadata.match(field)?.length !== 1) throw new Error('Expected one Python distribution version.');
writeFileSync(project, metadata.replace(field, `version = "${version}"`));

// The tagged guides and PyPI description must install the wheel built from this commit.
const pythonGuides = ['README.md', 'docs/python/README.md', 'docs/python/mcp.md', 'sdk/python/README.md'];
const minimum = metadata.match(/^requires-python = ">=([0-9.]+)"$/m)[1];
for (const file of pythonGuides) {
  const source = readFileSync(file, 'utf8')
    .replaceAll('# From the repository root with Rust installed\n', '')
    .replaceAll(
      "python -m pip install './sdk/python[",
      "python -m pip install --only-binary=agent-inside 'agent-inside[",
    );
  const pin = /(agent-inside\[(?:chat|mcp|chat,mcp)\])(?:==\d+\.\d+\.\d+)?(?=')/g;
  if (!source.match(pin)) throw new Error('Check the Python installation command in ' + file);
  writeFileSync(
    file,
    source
      .replace(pin, (_, prefix) => prefix + '==' + version)
      .replace(/CPython \d+\.\d+\+ on Linux/g, 'CPython ' + minimum + '+ on Linux'),
  );
}

const files = globSync('sdk/typescript/*/package.json');
for (const file of files) {
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  pkg.version = version;
  if (pkg.peerDependencies?.['@agent-inside/core']) pkg.peerDependencies['@agent-inside/core'] = version;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {
  stdio: 'inherit',
});
// npm records local file dependencies separately when install-links is enabled.
const playground = 'playground/package-lock.json';
const lock = JSON.parse(readFileSync(playground, 'utf8'));
const core = lock.packages['node_modules/@agent-inside/core'];
const mcp = lock.packages['node_modules/@agent-inside/mcp'];
core.version = version;
mcp.version = version;
mcp.peerDependencies['@agent-inside/core'] = version;
writeFileSync(playground, JSON.stringify(lock, null, 2) + '\n');
execFileSync('git', ['add', project, ...pythonGuides, ...files, 'package-lock.json', playground]);
