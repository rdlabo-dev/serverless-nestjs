import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

test('local links in the guides resolve to files in this checkout', () => {
  const missing = [];
  for (const file of globSync(['*.md', 'docs/**/*.md', 'packages/*/README.md', 'examples/*/README.md', 'test/README.md'])) {
    const markdown = readFileSync(file, 'utf8');
    for (const [, path] of markdown.matchAll(/\]\(([^#\s)]+)(?:#[^)]*)?\)/g)) {
      if (/^\w+:/.test(path)) continue;
      if (!existsSync(resolve(dirname(file), path))) missing.push(file + ' → ' + path);
    }
  }
  assert.deepEqual(missing, []);
});
