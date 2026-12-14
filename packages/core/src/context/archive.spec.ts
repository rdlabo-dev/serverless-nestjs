import { expect, it, vi } from 'vitest';
import { createTranscriptArchive, openTranscript } from './index.js';

const question = { id: 'q', speaker: 'user' as const };
const answer = { id: 'a', speaker: 'assistant' as const, replyTo: 'q' };

it('keeps only a continuous readable suffix and stops at gaps', async () => {
  const archive = createTranscriptArchive('next');
  const load = vi.fn(async () => ({ items: [answer, question, undefined, question], nextCursor: 'older' }));
  await archive.extend(load);
  await archive.extend(load);
  expect(load).toHaveBeenCalledTimes(1);
  expect(archive.history([])).toEqual([question, answer]);
  expect(archive.canCompact(archive.history([]))).toBe(false);
});

it('retries a failed page, bounds work per turn and stops cursor cycles', async () => {
  const archive = createTranscriptArchive('a');
  await expect(archive.extend(async () => { throw Error('offline'); })).rejects.toThrow('offline');
  const load = vi.fn(async (before: string) => ({ items: [], nextCursor: before === 'a' ? 'b' : 'a' }));
  await archive.extend(load);
  await archive.extend(load);
  expect(load.mock.calls).toEqual([['a'], ['b']]);
  expect(archive.canCompact([])).toBe(false);
});

it('ignores a late page after another load advanced the same cursor', async () => {
  const archive = createTranscriptArchive('next');
  const stale = archive.extend(async () => {
    await archive.extend(async () => ({ items: [answer, question] }));
    return { items: [question], nextCursor: 'older' };
  });
  await stale;
  expect(archive.history([])).toEqual([question, answer]);
  expect(archive.canCompact(archive.history([]))).toBe(true);
});

it('keeps a leading orphan visible to compaction after the last page', () => {
  const archive = createTranscriptArchive();
  const rows = archive.history([
    { ...answer, id: 'orphan', replyTo: 'deleted' },
    ...Array.from({ length: 12 }, (_, i) => [
      { ...question, id: 'q' + i },
      { ...answer, id: 'a' + i, replyTo: 'q' + i },
    ]).flat(),
  ]);
  const { memory } = openTranscript(rows, { project: (q) => q.id });
  expect(memory.incomplete).toBe(true);
  expect(memory.batch).toBeUndefined();
});
