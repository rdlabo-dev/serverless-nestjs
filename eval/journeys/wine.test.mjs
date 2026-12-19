import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from './wine.mjs';

for (const channel of ['workers', 'sdk'])
  test(channel + ' wine selection survives follow-ups but stock needs fresh evidence', async () => {
    const result = await run({ channel });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(
      result.turns.map(t => t.calls.map(c => c.name)),
      [['stock'], ['stockDetail'], [], ['stock'], ['wineGuide']],
    );
    const wrong = await run({ channel, scenario: 'wrongSource' });
    assert.equal(wrong.turns[3].text, result.turns[3].text);
    assert.equal(wrong.turns[3].ok, false);
    assert.equal(wrong.ok, false);
  });

test('a rejected stock draft can switch from reference material to fresh inventory', async () => {
  const result = await run({ scenario: 'repair' });
  assert.ok(result.ok, JSON.stringify(result));
  const stock = result.turns[3];
  assert.deepEqual(
    stock.calls.map(c => c.name),
    ['wineGuide', 'stock'],
  );
  assert.equal(stock.offered[0], 1);
  assert.ok(stock.offered[2] > 1);
});

test('historical comparison controls still measure forced selection separately from the public agent', async () => {
  const a = await run({ variant: 'A' });
  const b = await run({ variant: 'B' });
  assert.ok(a.ok && b.ok);
  assert.equal(a.turns[0].offered[0], 1);
  assert.ok(b.turns[0].offered[0] > 1);
});
