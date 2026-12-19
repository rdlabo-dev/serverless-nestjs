import { smallerHandoff, planGroupedCompaction, resumeMemory } from './compaction.js';
import type { Checkpoint, TranscriptThresholds, Memory } from './compaction.js';

/** Read conversation memory and advance its checkpoint. */
export interface Transcript {
  /** Compaction state for the next turn. */
  readonly memory: Memory;
  /** Commit the accepted checkpoint and return the boundary to persist. */
  advance(accepted?: Checkpoint): Checkpoint | undefined;
}

export interface TranscriptRow {
  id: string;
  speaker: 'user' | 'assistant';
  replyTo?: string;
  checkpoint?: Checkpoint;
}

function scanTranscript<Row extends TranscriptRow>(rows: readonly Row[]) {
  let checkpoint: Checkpoint | undefined;
  const questions = new Map<string, Row>();
  const pairs: { question: Row; reply: Row }[] = [];
  const loaded = new Set(rows.map(row => row.id));
  const completed = new Map<string, number>();
  let unresolved = -1;
  let latest: Row | undefined;
  for (const [index, row] of rows.entries()) {
    if (row.speaker === 'user') {
      if (!questions.has(row.id)) questions.set(row.id, row);
      latest = questions.get(row.id);
      continue;
    }
    const question = row.replyTo === undefined ? latest : questions.get(row.replyTo);
    if (completed.has(row.id)) continue;
    if (!question) {
      // A delayed reply may refer to a question on an older page. Until
      // that page is loaded we cannot safely advance past the reply.
      if (row.replyTo !== undefined && !loaded.has(row.replyTo)) unresolved = index;
      continue;
    }
    // A cursor on a matched reply may refer to an earlier complete pair or
    // a page that is still missing. Never skip a future or orphaned reply.
    if (row.checkpoint && (completed.has(row.checkpoint.through) || !loaded.has(row.checkpoint.through))) {
      const current = checkpoint && completed.get(checkpoint.through);
      const candidate = completed.get(row.checkpoint.through);
      if (current === undefined || (candidate !== undefined && candidate > current)) checkpoint = row.checkpoint;
    }
    pairs.push({ question, reply: row });
    completed.set(row.id, index);
  }
  return {
    questions,
    pairs,
    checkpoint,
    covered: !!checkpoint && (completed.get(checkpoint.through) ?? -1) > unresolved,
    unresolved: unresolved >= 0,
  };
}

// Replay in question order, keeping even delayed replies with their own
// question. Compaction instead uses reply order for its immutable cursor.
/** Group replies with their questions in question order, even when replies arrive late. */
export function dialogueRows<Row extends TranscriptRow>(rows: readonly Row[]): Row[] {
  const { questions, pairs } = scanTranscript(rows);
  const groups = new Map(Array.from(questions, ([id, row]) => [id, [row]]));
  for (const { question, reply } of pairs) groups.get(question.id)!.push(reply);
  return Array.from(groups.values()).flat();
}

// A paginated client can stop loading older pages once the accepted
// checkpoint and the complete pair it covers are present, with no unresolved later reply.
/** Check whether a transcript page includes the checkpoint and the complete exchange it covers. */
export function hasCheckpointBoundary(rows: readonly TranscriptRow[]): boolean {
  return scanTranscript(rows).covered;
}

// Project only complete pairs from an authorized transcript. The host decides
// which fields are safe for the model. Keep the full queue across UI steps.
/** Project completed exchanges from an authorized transcript into conversation memory. */
export function openTranscript<Row extends TranscriptRow>(
  rows: readonly Row[],
  options: {
    project(question: Row, reply: Row): string;
    recentTurns?: number;
    canCompact?: boolean;
    compaction?: TranscriptThresholds;
  },
): Transcript {
  const { pairs, checkpoint, covered, unresolved } = scanTranscript(rows);
  const turns = pairs.map(({ question, reply }) => ({
    id: reply.id,
    text: options.project(question, reply),
  }));
  let memory = planGroupedCompaction(
    turns,
    pairs.map(({ question }) => question.id),
    checkpoint,
    {
      recentTurns: options.recentTurns,
      canCompact: options.canCompact !== false && (!unresolved || covered),
      compaction: options.compaction,
    },
  );
  // A missing cursor may be a late page or a deletion. Never reuse its
  // summary until the corresponding exchange is available.
  if (checkpoint && !covered) memory = { pending: memory.pending, incomplete: true };
  return {
    get memory() {
      return memory;
    },
    // Only an acknowledged batch may advance the cursor. A missing or stale
    // response puts the original turns back, including any clipped in transit.
    advance(accepted?: Checkpoint) {
      const next =
        accepted &&
        accepted.summary.trim() &&
        accepted.through === memory.batch?.through &&
        smallerHandoff(memory, accepted)
          ? accepted
          : memory.checkpoint;
      memory = resumeMemory(memory, next);
      return memory.checkpoint;
    },
  };
}
