import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from './wine.mjs';

for (const channel of ['workers', 'sdk']) test(channel + ' a wine selection survives follow-ups but stock needs fresh evidence', async () => {
  const result = await run({ channel });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.turns.map(t => t.calls.map(c => c.name)), [
    ['stock'], ['stockDetail'], [], ['stock'], ['wineGuide'],
  ]);
  const wrong = await run({ channel, wrongSource: true });
  assert.equal(wrong.turns[3].text, result.turns[3].text);
  assert.equal(wrong.turns[3].ok, false);
  assert.equal(wrong.ok, false);
});
