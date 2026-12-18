import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDocs, pinDocs } from './package-docs.mjs';
import { join, posix } from 'node:path';

// Check the installed manifest and the files npm actually included.
export function checkPackage(pkg, cwd, coreVersion) {
  const base = join(cwd, 'node_modules', pkg.name);
  const manifest = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'));
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
  assert.notEqual(coreVersion, '0.0.0', 'Set a package version before packing');
  assert.equal(manifest.version, coreVersion, pkg.name + ' must match the Core version');
  if (['@agent-inside/auth', '@agent-inside/mcp', '@agent-inside/otel'].includes(pkg.name)) {
    assert.equal(
      manifest.peerDependencies['@agent-inside/core'],
      coreVersion,
      pkg.name + ' requires a matching Core peer',
    );
  }
  const files = new Set(pkg.files.map(entry => entry.path));
  const requireFile = path => assert.ok(files.has(posix.normalize(path)), pkg.name + ' missing ' + path);
  requireFile('LICENSE');
  requireFile('README.md');
  const readme = readFileSync(join(base, 'README.md'), 'utf8');
  // Local previews simulate tag substitution. Tagged builds must already be pinned.
  checkDocs(process.env.GITHUB_REF_TYPE === 'tag' ? readme : pinDocs(readme, coreVersion), coreVersion);
  for (const entry of Object.values(manifest.exports)) {
    requireFile(entry.types);
    requireFile(entry.default);
  }
  for (const file of files) {
    if (!file.endsWith('.map')) continue;
    const map = JSON.parse(readFileSync(join(base, file), 'utf8'));
    for (const source of map.sources) requireFile(posix.join(posix.dirname(file), source));
  }
}
