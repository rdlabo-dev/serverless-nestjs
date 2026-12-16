import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

function prose(file) {
  return readFileSync(file, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '');
}

// GitHub-style fragments for the ATX headings used in these guides.
function headings(file) {
  const ids = new Set();
  for (const [, title] of prose(file).matchAll(/^#{1,6} +(.+)$/gm)) {
    const slug = title.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replaceAll(' ', '-');
    let id = slug;
    for (let suffix = 1; ids.has(id); suffix++) id = slug + '-' + suffix;
    ids.add(id);
  }
  return ids;
}

test('local links in the guides resolve to files and headings in this checkout', () => {
  const missing = [];
  const guides = ['*.md', 'docs/**/*.md', 'packages/*/README.md', 'examples/*/README.md', 'test/README.md', 'runtime/turn/*.md'];
  for (const file of globSync(guides)) {
    for (const [, link] of prose(file).matchAll(/\]\(([^\s)]+)\)/g)) {
      const repo = 'https://github.com/rdlabo-dev/agent-inside/';
      const local = [repo + 'blob/main/', repo + 'tree/main/'].find(prefix => link.startsWith(prefix));
      if (!local && /^\w+:/.test(link)) continue;
      const [path, fragment] = link.slice(local?.length ?? 0).split('#');
      const target = path ? resolve(local ? '.' : dirname(file), decodeURIComponent(path)) : file;
      if (!existsSync(target) || (fragment && target.endsWith('.md') && !headings(target).has(decodeURIComponent(fragment))))
        missing.push(file + ' → ' + link);
    }
  }
  assert.deepEqual(missing, []);
});

test('the Python quick start matches the runnable SQLite example', () => {
  const source = readFileSync('runtime/turn/inventory.py', 'utf8');
  const snippet = readFileSync('README.md', 'utf8').match(/^```python\r?\n([\s\S]*?)^```/m)?.[1];
  assert.ok(snippet, 'Include the Python example in the README');
  const [imports, example] = snippet.trim().split(/\n\n(?=async def )/);
  assert.ok(source.includes(imports) && source.includes(example), 'Keep the quick start in sync with inventory.py');
});
