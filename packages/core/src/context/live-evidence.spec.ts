import { it, expect } from 'vitest';
import { liveHistory } from './live-history.js';
import { compactResult, compressible } from './live-evidence.js';

it('shrinks only registered evidence and keeps the wire representation private', () => {
  const raw = { secret: 'hidden', toJSON: () => ({ count: 4, rows: ['x'.repeat(2000)] }) };
  const item = compressible({ value: raw as unknown }, () => ({ value: compactResult(raw) }));
  const user = { value: raw };
  const messages = [user, item];
  const live = liveHistory();
  expect(live.shrink(messages)).toBe(true);
  expect(messages[0]).toBe(user);
  expect(messages[1]?.value).toMatchObject({ outputOmitted: true, retainedFields: { count: 4 } });
  expect(JSON.stringify(messages[1])).not.toContain('hidden');
  expect(item.value).toBe(raw);
  expect(live.shrink(messages)).toBe(false);
});
