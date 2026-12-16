import test from 'node:test';
import assert from 'node:assert/strict';
import { textPage } from '@agent-inside/core/context';

test('pages preserve Unicode and keep the entire JSON envelope within the byte limit', () => {
  const source = '𝄞🍷"\n\\\0é€'.repeat(200);
  let offset = 0;
  let restored = '';
  do {
    const page = textPage(source, offset, 128);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 128);
    assert.ok(page.text.length > 0 && page.text.isWellFormed());
    assert.ok(page.nextOffset === null || page.nextOffset > offset);
    restored += page.text;
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(restored, source);
  assert.deepEqual(textPage(''), { text: '', nextOffset: null });
  for (const invalid of [1, -1, 0.5, NaN, source.length + 1])
    assert.throws(() => textPage(source, invalid), RangeError);
});

test('a null cursor also fits when the numeric offset uses fewer than four digits', () => {
  const source = 'a'.repeat(100);
  const first = textPage(source, 0, 128);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 128);
  assert.equal(first.text + textPage(source, first.nextOffset, 128).text, source);
});

test('a result cursor never applies an old offset to changed data', async () => {
  const { pageToolResult } = await import('@agent-inside/core/tools');
  const small = { items: [1] };
  assert.deepEqual(await pageToolResult(small), small);
  const first = await pageToolResult({ items: ['🍷'.repeat(3000)] });
  assert.ok(first.nextCursor);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 8192);
  const second = await pageToolResult({ items: ['🍷'.repeat(3000)] }, first.nextCursor);
  assert.equal(second.restarted, false);
  assert.equal(second.nextCursor, null);
  assert.equal(JSON.parse(first.text + second.text).items[0], '🍷'.repeat(3000));
  const changed = await pageToolResult(small, first.nextCursor);
  assert.deepEqual(changed, { text: JSON.stringify(small), restarted: true, nextCursor: null });
  const digest = first.nextCursor.split(':')[0];
  const offset = first.text.indexOf('🍷') + 1;
  for (const cursor of [digest + ':' + offset, first.nextCursor + ':extra']) {
    const restarted = await pageToolResult({ items: ['🍷'.repeat(3000)] }, cursor);
    assert.deepEqual(restarted, { ...first, restarted: true });
  }
});
