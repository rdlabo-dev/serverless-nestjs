import { runtime } from '../loop/runtime.js';
import { it, expect } from 'vitest';
import { liveHistory } from './live-history.js';
import { compactResult, compressible } from './live-evidence.js';

it('shrinks only registered evidence and keeps the wire representation private', () => {
  const { core } = runtime();
  const raw = { secret: 'hidden', toJSON: () => ({ count: 4, rows: ['x'.repeat(2000)] }) };
  const item = compressible({ value: raw as unknown }, () => ({ value: compactResult(raw, false, core) }));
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

it('reduces old evidence before removing dialogue or touching newer evidence', () => {
  const live = liveHistory();
  const prefix = live.render({ pending: [{ text: 'last correction ' + 'y'.repeat(1500) }] });
  const old = compressible({ data: 'x'.repeat(1200) }, () => ({ data: 'total 12' }));
  const current = compressible({ data: 'z'.repeat(700) }, () => ({ data: 'total 10' }));
  const messages = [prefix, old, current];
  expect(live.fit(messages, 2800)).toBe(true);
  expect(JSON.stringify(messages)).toContain('last correction');
  expect(messages[1]).toEqual({ data: 'total 12' });
  expect(messages[2]).toBe(current);
});

it('uses the Rust turn for byte, UTF-16, field and summary limits', () => {
  const core = runtime().core;
  expect(compactResult('a'.repeat(189), false, core)).toBeUndefined();
  expect(compactResult('a'.repeat(190), false, core)).toEqual({
    completed: true,
    outputOmitted: true,
    originalBytes: 192,
  });
  const small = '🍷'.repeat(32);
  const raw = { small, long: small + 'A', count: 0, open: false, none: null, rows: ['x'.repeat(2000)] };
  expect(compactResult(raw, false, core)).toEqual({
    completed: true,
    outputOmitted: true,
    originalBytes: new TextEncoder().encode(JSON.stringify(raw)).length,
    retainedFields: { small, count: 0, open: false },
  });
  expect(compactResult(raw, true, core)).not.toHaveProperty('retainedFields');
  expect(core.keep_summary(400, 200, 1)).toBe(0);
  expect(core.keep_summary(401, 200, 1)).toBe(1);
  expect(core.keep_summary(401, 100, 0)).toBe(0);
});
