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
  await expect(
    archive.extend(async () => {
      throw Error('offline');
    }),
  ).rejects.toThrow('offline');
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
  const { memory } = openTranscript(rows, { project: q => q.id });
  expect(memory.incomplete).toBe(true);
  expect(memory.batch).toBeUndefined();
});

it('reports retryable gaps separately from pagination and a complete empty archive', async () => {
  const archive = createTranscriptArchive('next');
  const boundary = [
    question,
    answer,
    { ...answer, id: 'next', checkpoint: { through: answer.id, summary: 'Prior pair' } },
  ];
  expect(archive.status()).toBe('pending');
  expect(archive.retryable()).toBe(false);
  expect(archive.canCompact(boundary)).toBe(true);
  await expect(
    archive.extend(() => {
      throw Error('offline');
    }),
  ).rejects.toThrow('offline');
  expect(archive.status()).toBe('incomplete');
  expect(archive.retryable()).toBe(true);
  expect(archive.canCompact(boundary)).toBe(false);
  await archive.extend(async () => ({ items: [] }));
  expect(archive.status()).toBe('complete');
  expect(archive.retryable()).toBe(false);
  expect(archive.canCompact(boundary)).toBe(true);
  expect(archive.history([])).toEqual([]);
  expect(createTranscriptArchive(null, true).status()).toBe('incomplete');
  expect(createTranscriptArchive(null, true).retryable()).toBe(false);
});

it('an obsolete failed load cannot invalidate a completed archive', async () => {
  const archive = createTranscriptArchive('older');
  await expect(
    archive.extend(async () => {
      await archive.extend(async () => ({ items: [] }));
      throw Error('late');
    }),
  ).rejects.toThrow('late');
  expect(archive.status()).toBe('complete');
  expect(archive.retryable()).toBe(false);
});
