import { expect, it } from 'vitest';
import { transcriptFormat, openTranscript } from './index.js';
import { dialogueRows, hasCheckpointBoundary } from './transcript.js';
import { resumeMemory } from './compaction.js';
import { memorySchemas } from './schema.js';

function project(q: { id: string }, a: { id: string }) {
  return q.id + '/' + a.id;
}
const rows = Array.from({ length: 10 }, (_, i) => [
  { speaker: 'user' as const, id: 'q' + i },
  { speaker: 'assistant' as const, id: 'a' + i, replyTo: 'q' + i },
]).flat();

it('advances only a matching batch and keeps the tail across subsequent steps', () => {
  const session = openTranscript(rows, { project });
  expect(session.memory.batch?.turns).toHaveLength(7);
  const checkpoint = { through: 'a6', summary: 'reviewed' };
  expect(session.advance(checkpoint)).toEqual(checkpoint);
  expect(session.advance()).toEqual(checkpoint);
  expect(session.memory.batch).toBeUndefined();
  expect(session.memory.pending?.map(t => t.id)).toEqual(['a7', 'a8', 'a9']);
});

it('restores an unconfirmed batch without losing the last accepted checkpoint', () => {
  const checkpoint = { through: 'a0', summary: 'previous' };
  const session = openTranscript(
    rows.map(row => (row.id === 'a1' ? { ...row, checkpoint } : row)),
    { project },
  );
  expect(session.memory.batch?.through).toBe('a6');
  expect(session.advance({ through: 'a9', summary: 'wrong batch' })).toEqual(checkpoint);
  expect(session.memory.pending?.map(t => t.text)).toEqual(
    rows
      .slice(2)
      .filter(r => r.speaker === 'assistant')
      .map(r => r.replyTo + '/' + r.id),
  );
});

it('skips orphan and mismatched replies and blocks compaction for partial transcripts', () => {
  const session = openTranscript([rows[1]!, { speaker: 'user', id: 'orphan' }, rows[3]!, ...rows], {
    project,
    canCompact: false,
  });
  expect(session.memory.incomplete).toBe(true);
  expect(session.memory.batch).toBeUndefined();
  expect(session.memory.pending).toHaveLength(10);
});

it('validates the wire format against the actual compaction plan, requiring an ID for each turn', () => {
  const { memory } = memorySchemas({ maxIdLength: 80, maxTextLength: 65536 });
  const { batch } = openTranscript(rows, { project }).memory;
  expect(memory.safeParse({ batch }).success).toBe(true);
  expect(memory.safeParse({ batch: { ...batch, ids: undefined } }).success).toBe(false);
  expect(memory.safeParse({ batch: { ...batch, through: 'a9' } }).success).toBe(false);
  expect(memory.safeParse({ batch: { ...batch, ids: ['a6'] } }).success).toBe(false);
});

it('never lets an orphan, mismatched or future checkpoint hide a valid turn', () => {
  const checkpoint = { through: 'a1', summary: 'invalid' };
  const orphan = { speaker: 'assistant' as const, id: 'bad', replyTo: 'other', checkpoint };
  for (const input of [
    [...rows.slice(0, 4), orphan],
    [...rows.slice(0, 3), orphan, rows[3]!],
    [rows[0]!, { ...rows[1]!, checkpoint }, ...rows.slice(2, 4)],
  ]) {
    expect(hasCheckpointBoundary(input)).toBe(false);
    const { memory } = openTranscript(input, { project });
    expect(memory.checkpoint).toBeUndefined();
    expect(memory.pending?.map(turn => turn.id)).toEqual(['a0', 'a1']);
  }
});

it('keeps an unloaded checkpoint incomplete until the corresponding pair is loaded', () => {
  const checkpoint = { through: 'a0', summary: 'previous' };
  const suffix = [rows[2]!, { ...rows[3]!, checkpoint }];
  expect(hasCheckpointBoundary(suffix)).toBe(false);
  expect(openTranscript(suffix, { project }).memory).toEqual({
    pending: [{ id: 'a1', text: 'q1/a1' }],
    incomplete: true,
  });
  expect(hasCheckpointBoundary([...rows.slice(0, 2), ...suffix])).toBe(true);
});

it('matches delayed replies by ID and keeps independent ordering for replay and compaction', () => {
  const input = [rows[0]!, rows[2]!, rows[3]!, rows[1]!, rows[1]!];
  expect(dialogueRows(input)).toEqual(rows.slice(0, 4));
  expect(openTranscript(input, { project }).memory.pending).toEqual([
    { id: 'a1', text: 'q1/a1' },
    { id: 'a0', text: 'q0/a0' },
  ]);
});

it('retains follow-up answers with their question and resumes before a correction when the reply omits replyTo', () => {
  const correction = { id: 'fix', speaker: 'assistant' as const };
  const tail = { id: 'tail', speaker: 'assistant' as const, replyTo: 'q9' };
  const input = [...rows.slice(0, 14), correction, ...rows.slice(14), tail];
  const { memory } = openTranscript(input, { project });
  expect(memory.batch?.through).toBe('fix');
  expect(memory.batch?.turns.at(-1)).toBe('q6/fix');
  expect(memory.pending?.map(t => t.id)).toEqual(['a7', 'a8', 'a9', 'tail']);
  expect(resumeMemory(memory, undefined, new Set(['a6', 'a7'])).pending?.map(t => t.id)).toEqual([
    'a0',
    'a1',
    'a2',
    'a3',
    'a4',
    'a5',
    'fix',
    'a8',
    'a9',
    'tail',
  ]);
  const checkpoint = { through: 'a6', summary: 'before correction' };
  const restored = openTranscript([...input.slice(0, -1), { ...tail, checkpoint }], { project });
  expect(restored.memory.pending?.map(t => t.id)).toEqual(['fix', 'a7', 'a8', 'a9', 'tail']);
});

it('ends a batch before a question whose correction would exceed the batch limit', () => {
  const input = [...rows.slice(0, 16), { id: 'fix', speaker: 'assistant' as const }, ...rows.slice(16)];
  const { memory } = openTranscript(input, { project, recentTurns: 2 });
  expect(memory.batch?.through).toBe('a6');
  expect(memory.pending?.map(t => t.id)).toEqual(['a7', 'fix', 'a8', 'a9']);
});

it('requires the question behind a delayed reply after the checkpoint before stopping pagination', () => {
  const checkpoint = { through: 'a1', summary: 'saved' };
  const delayed = { id: 'correction', speaker: 'assistant' as const, replyTo: 'q0' };
  const suffix = [rows[2]!, rows[3]!, delayed, rows[4]!, { ...rows[5]!, checkpoint }];
  expect(hasCheckpointBoundary(suffix)).toBe(false);
  expect(hasCheckpointBoundary([delayed, ...suffix.filter(row => row !== delayed)])).toBe(true);
  const complete = [...rows.slice(0, 2), ...suffix];
  expect(hasCheckpointBoundary(complete)).toBe(true);
  expect(openTranscript(complete, { project }).memory.pending?.map(t => t.id)).toEqual(['correction', 'a2']);
});

it('does not advance past unresolved replies even without a pagination callback', () => {
  const correction = { speaker: 'assistant' as const, id: 'fix', replyTo: 'earlier' };
  const partial = [...rows.slice(0, 2), correction, ...rows.slice(2)];
  expect(openTranscript(partial, { project }).memory).toMatchObject({ incomplete: true });
  expect(openTranscript(partial, { project, canCompact: true }).memory.batch).toBeUndefined();
  expect(openTranscript([{ speaker: 'user', id: 'earlier' }, ...partial], { project }).memory.batch?.ids).toContain(
    'fix',
  );
});

it('keeps the furthest confirmed boundary when an older reply arrives later', () => {
  const checkpoint = { through: 'a6', summary: 'newer' };
  const timeline = rows.map(row =>
    row.id === 'a8'
      ? { ...row, checkpoint }
      : row.id === 'a9'
        ? { ...row, checkpoint: { through: 'a2', summary: 'stale' } }
        : row,
  );
  const { memory } = openTranscript(timeline, { project });
  expect(memory.checkpoint).toEqual(checkpoint);
  expect(memory.pending?.map(row => row.id)).toEqual(['a7', 'a8', 'a9']);
});

it('applies transcript thresholds per question and leaves recent questions intact', () => {
  const format = transcriptFormat({
    tags: { user: 'U ', assistant: 'A ', events: [] },
    maxTextLength: 100,
    metadata: () => ({}),
    facts: () => ({}),
    compaction: { turns: 2 },
  });
  const input = [
    ...rows.slice(0, 2),
    { speaker: 'assistant' as const, id: 'fix', replyTo: 'q0' },
    ...rows.slice(2, 10),
  ].map((row, time) => ({ ...row, time, text: row.id }));
  expect(format.memory(input.slice(0, -2), String).memory.batch).toBeUndefined();
  expect(format.memory(input, String).memory.batch?.ids).toEqual(['a0', 'fix', 'a1']);
});

it('orders identical timestamps by reply identity and rejects a larger UTF-8 envelope', () => {
  const same = rows.map(row => ({ ...row, createdAt: 100 }));
  const transcript = openTranscript([...same.slice(2, 4), ...same.slice(0, 2), ...same.slice(4)], {
    project,
  });
  expect(transcript.memory.batch?.ids).toEqual(['a1', 'a0', 'a2', 'a3', 'a4', 'a5', 'a6']);
  expect(transcript.advance({ through: 'a6', summary: '★'.repeat(30) })).toBeUndefined();
  expect(transcript.memory.pending).toHaveLength(10);
  expect(transcript.memory.batch).toBeUndefined();
});
