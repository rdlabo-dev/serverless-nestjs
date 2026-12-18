import { expect, it } from 'vitest';
import { planCompaction, fitMemory, memoryReserveBytes } from './index.js';
import { Observation } from '../conversation/observation.js';
import { decisions } from '../loop/decisions.js';
import { measureHandoff } from './compaction.js';

const batch = { through: '2', ids: ['1', '2'], turns: ['old', 'new'] };

it('restores an oversized batch without repeating visible turns', () => {
  expect(fitMemory({ batch }, new Set(['1']), 32)).toEqual({ pending: [{ id: '2', text: 'new' }] });
});

it('keeps the checkpoint and signals a gap when no whole turn fits', () => {
  const checkpoint = { through: '0', summary: 'earlier' };
  expect(fitMemory({ batch, checkpoint }, new Set(), 0)).toEqual({ checkpoint, incomplete: true });
});

it('omits empty memory when all pending turns are visible', () => {
  expect(fitMemory({ pending: [{ id: '1', text: 'old' }] }, new Set(['1']), 0)).toBeUndefined();
});

it('budgets for the checkpoint, escaped text and gap marker in a JSON request', () => {
  const request = { messages: ['Question'] };
  const checkpoint = { through: '0', summary: 'Summary' };
  const pending = [{ text: 'Old €'.repeat(100) }, { text: 'Latest "answer"' }];
  const memory = { checkpoint, pending };
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const limit = bytes(request) + memoryReserveBytes(memory) + bytes(pending[1]) + 1;
  const fitted = fitMemory(memory, new Set(), limit - bytes(request) - memoryReserveBytes(memory));
  expect(fitted).toEqual({ checkpoint, pending: pending.slice(1), incomplete: true });
  expect(bytes({ ...request, memory: fitted })).toBeLessThanOrEqual(limit);
  expect(memoryReserveBytes(undefined)).toBe(0);
});

it('waits for the configured backlog even when it exceeds one batch', () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({ id: String(i), text: 'x' }));
  const plan = (n: number, bytes: number) =>
    planCompaction(turns.slice(0, n), undefined, { recentTurns: 0, compaction: { turns: 12, bytes } });
  expect(plan(11, 45).batch).toBeUndefined();
  expect(plan(12, 100).batch?.turns).toHaveLength(8);
  expect(plan(11, 44).batch?.turns).toHaveLength(8);
  expect(plan(11, 44).pending).toEqual(turns.slice(8, 11));
});

it('counts UTF-8 and JSON escaping only outside the protected tail', () => {
  const turns = [
    { id: '1', text: '€\n' },
    { id: '2', text: 'z'.repeat(5000) },
  ];
  expect(planCompaction(turns, undefined, { recentTurns: 1, compaction: { bytes: 9 } }).batch).toBeUndefined();
  expect(planCompaction(turns, undefined, { recentTurns: 1, compaction: { bytes: 8 } }).batch?.through).toBe('1');
  expect(
    planCompaction(turns, undefined, { recentTurns: 1, canCompact: false, compaction: { turns: 1 } }).batch,
  ).toBeUndefined();
});

it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])('rejects invalid thresholds (%s)', value => {
  for (const key of ['turns', 'bytes'])
    expect(() => planCompaction([], undefined, { compaction: { [key]: value } })).toThrow('compaction.' + key);
});

it('rejects an unsupported tokenizer without reading it or suggesting an agent setting', () => {
  const compaction = Object.create({
    get countTokens() {
      throw new Error('unexpected getter');
    },
  });
  expect(() => planCompaction([], undefined, { compaction })).toThrow(
    'Unsupported compaction.countTokens. Use turns or bytes.',
  );
});

it('never bypasses a caller veto when switching to named options', () => {
  const turns = [{ id: 'a', text: 'older' }];
  expect(planCompaction(turns, undefined, { recentTurns: 0, compaction: { turns: 1 } }, false).batch).toBeUndefined();
  expect(planCompaction(turns, undefined, 0, false).incomplete).toBe(true);
});

it('sizes a short handoff against the actual escaped history before generation', async () => {
  const previous = { through: '1', summary: 'Earlier "question"', constraints: ['Keep ¥ prices'] };
  const memory = {
    checkpoint: previous,
    batch: {
      through: '3',
      turns: [JSON.stringify({ user: '4名の見積りは？', assistant: '合計19,500円です。' })],
    },
    pending: [{ text: 'not part of this batch'.repeat(30) }],
  };
  const { beforeBytes, afterBytes } = measureHandoff(memory, { ...previous, through: '3', summary: '' });
  const available = beforeBytes - afterBytes - 1;
  const driver = decisions(
    'next',
    {
      jev: async () => ({ answers: { review: { type: 'choice', choice: 'accept' } }, tokens: 1 }),
    },
    new Observation(),
  );
  const result = await driver.checkpoint(memory, undefined, async system => {
    expect(system).toContain(available + ' UTF-8 bytes');
    return '4名見積り19,500円';
  });
  expect(result).toEqual({ ...previous, through: '3', summary: '4名見積り19,500円' });
  // Even a reviewed draft at byte parity must fall back to raw history.
  const expanded = await driver.checkpoint(memory, undefined, async () => 'x'.repeat(available + 1));
  expect(expanded).toEqual(previous);
});

it('keeps the transcript without buying a handoff when even its envelope cannot shrink', async () => {
  const driver = decisions('next', { jev: async () => undefined }, new Observation());
  const memory = { batch: { through: '1', turns: ['x'] } };
  const result = await driver.checkpoint(memory, undefined, async () => {
    throw Error('impossible to shrink');
  });
  expect(result).toBeUndefined();
});
