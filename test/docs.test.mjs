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
  const guides = ['*.md', 'docs/**/*.md', 'sdk/typescript/*/README.md', 'sdk/typescript/core/src/*.md', 'examples/typescript/*/README.md', 'test/README.md', 'runtime/*.md', 'sdk/python/README.md', 'eval/turn/*.md'];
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

test('the first conversation stops before the follow-up when authentication fails', async (t) => {
  const example = file => readFileSync(file, 'utf8').split('```js\n')[1].split('```')[0];
  const guide = example('docs/typescript/README.md');
  assert.equal(example('sdk/typescript/core/README.md'), guide);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(body);
    return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 });
  });
  const source = guide
    .replace(/from '([^']+)'/g, (_, name) => `from '${import.meta.resolve(name)}'`)
    .replace('process.env.OPENROUTER_API_KEY', "'test-key'")
    .replace('process.env.OPENROUTER_MODEL', "'test-model'");
  await assert.rejects(import('data:text/javascript,' + encodeURIComponent(source)), /error/);
  assert.ok(requests.some(body => body.includes('A table for four tonight?')));
  assert.ok(requests.every(body => !body.includes('For six?')));
});

test('each shared documentation topic has its own page in both SDKs', () => {
  const table = prose('README.md').split('## Documentation')[1].trim().split(/\r?\n\s*\r?\n/)[0];
  const rows = table.split(/\r?\n/).slice(2);
  assert.ok(rows.length);
  const pages = new Set();
  for (const row of rows) {
    const links = Array.from(row.matchAll(/\]\(([^)]+)\)/g), match => match[1]);
    const page = links[0]?.match(/^docs\/typescript\/([^#]+\.md)$/)?.[1];
    assert.ok(page && !pages.has(page), row);
    assert.deepEqual(links, ['docs/typescript/' + page, 'docs/python/' + page], row);
    pages.add(page);
  }
});
