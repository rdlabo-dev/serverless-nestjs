import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';

export function prose(file) {
  return readFileSync(file, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '');
}

// GitHub-style fragments for the ATX headings used in these guides.
export function headings(file) {
  const ids = new Set();
  for (const [, title] of prose(file).matchAll(/^#{1,6} +(.+)$/gm)) {
    const slug = title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N} _-]/gu, '')
      .replaceAll(' ', '-');
    let id = slug;
    for (let suffix = 1; ids.has(id); suffix++) id = slug + '-' + suffix;
    ids.add(id);
  }
  return ids;
}

const repo = 'https://github.com/rdlabo-dev/agent-inside/';

export function pinDocs(text, version) {
  for (const kind of ['blob', 'tree']) {
    text = text.replaceAll(repo + kind + '/main/', repo + kind + '/v' + version + '/');
  }
  return text;
}

export function checkDocs(text, version) {
  const links = text
    .split(repo)
    .slice(1)
    .filter(link => /^(blob|tree)\//.test(link));
  assert.ok(links.length, 'Missing package documentation links');
  for (const link of links) {
    const [kind, ref, ...rest] = link.split(/[\s)"<>]/, 1)[0].split('/');
    assert.equal(ref, 'v' + version, 'Unpinned ' + kind + ' link: ' + link.split('\n')[0]);
    const [path, fragment] = rest.join('/').split('#').map(decodeURIComponent);
    assert.ok(existsSync(path), 'Missing package link target: ' + path);
    if (fragment && path.endsWith('.md'))
      assert.ok(headings(path).has(fragment), 'Missing heading: ' + path + '#' + fragment);
  }
}

// Only run in disposable packaging checkouts. Source guides follow main.
if (import.meta.main) {
  const { version } = JSON.parse(readFileSync('package.json'));
  const files = [...globSync('sdk/typescript/*/README.md'), 'sdk/python/README.md', 'sdk/python/pyproject.toml'];
  for (const file of files) {
    const pinned = pinDocs(readFileSync(file, 'utf8'), version);
    checkDocs(pinned, version);
    writeFileSync(file, pinned);
  }
}
