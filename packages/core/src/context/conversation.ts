import { signature } from '../tools/arguments.js';
import { batchSources } from './retention.js';
import { liveHistory } from './live-history.js';
import { planCompaction, fitPending } from './compaction.js';
import type { Checkpoint, CompactionOptions } from './compaction.js';
import { indexObservations, type Entry, type PackedTurns } from './history.js';

/** Non-text context attached to a turn: rendered role, tool outcomes, app-only references. */
export interface Observation {
  role?: string;
  tools?: { name: string; args: unknown; result?: unknown; error?: string }[];
  /** App-only data — never rendered into model input. */
  references?: unknown[];
}

export interface Conversation {
  /** The packed dialogue envelope. */
  history: PackedTurns<Observation>;
  /** Verbatim recent messages kept alongside the summary. */
  recent: string[];
  // Original messages between the last accepted checkpoint and the UI tail.
  pending?: string[];
  /** Reviewed summary covering earlier turns. */
  checkpoint?: Checkpoint;
}

export function restore(state?: Conversation) {
  if (!state) return;
  const { history, recent } = state;
  if (recent.length > history.messages.length) throw new RangeError('Recent messages exceed history length');
  if (
    state.checkpoint &&
    (!boundary(state.checkpoint, history.messages.length) ||
      String(Number(state.checkpoint.through)) !== state.checkpoint.through)
  )
    throw new RangeError('Missing conversation checkpoint target');
  const pending = state.pending ?? [];
  const end = history.messages.length - recent.length - pending.length;
  if (end < 0) throw new RangeError('Pending messages exceed history length');
  // A transcript restored from plain message pairs may have no observation
  // metadata. Preserve reply boundaries when selecting a suffix.
  const observations = indexObservations(history.observations);
  for (let turn = 1; turn < history.messages.length; turn += 2) {
    observations.set(turn, { ...observations.get(turn), turn, role: 'assistant' });
  }
  return {
    observations: [...observations.values()],
    messages: [...history.messages.slice(0, end), ...pending, ...recent],
  };
}

// Limit retained prose without splitting a Unicode code point. Structured
// observations and the independent display tail survive unchanged.
export function compact(text: string) {
  if (text.length <= 512) return text;
  const chars = Array.from(text);
  return chars.length > 512 ? chars.slice(0, 255).join('') + '…' + chars.slice(-256).join('') : text;
}

function boundary(checkpoint: Checkpoint | undefined, length: number) {
  const index = Number(checkpoint?.through);
  return Number.isSafeInteger(index) && index >= 0 && index < length && index % 2 === 1 ? index + 1 : 0;
}

export function recentWindow(count = 6) {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('recentCount must be a nonnegative integer');
  return count;
}

export function snapshot(state: PackedTurns<Observation>, count: number, checkpoint?: Checkpoint): Conversation {
  const end = Math.max(0, state.messages.length - count);
  const pending = state.messages.slice(boundary(checkpoint, state.messages.length), end);
  return {
    history: {
      ...state,
      messages: state.messages.map(compact),
    },
    recent: state.messages.slice(end),
    pending,
    ...(checkpoint && { checkpoint }),
  };
}

export function subjectKeys(row: Entry<Observation>) {
  if (typeof row === 'string') return [];
  return (row.context.tools ?? [])
    .filter((call) => call.result !== undefined)
    .map(signature);
}

export function prepareConversation(
  state: Conversation | undefined,
  count: number,
  budget: number,
  compaction?: CompactionOptions,
) {
  const restored = restore(state);
  const turns: { id: string; text: string }[] = [];
  const messages = restored?.messages ?? [];
  for (let i = 1; i < messages.length; i += 2)
    turns.push({ id: String(i), text: JSON.stringify({ user: messages[i - 1], assistant: messages[i] }) });
  const memory = planCompaction(turns, state?.checkpoint, {
    recentTurns: Math.ceil(count / 2),
    compaction: compaction && { turns: compaction.turns, bytes: compaction.bytes },
  });

  if (memory.batch?.ids)
    batchSources.set(memory.batch, {
      users: memory.batch.ids.map((id) => messages[Number(id) - 1]!),
      countTokens: compaction?.countTokens,
    });
  const live = liveHistory();
  function projectHistory(indices: number[], recentStart: number, checkpoint?: Checkpoint) {
    if (indices.at(-1) !== messages.length) throw new RangeError('The current question exceeds the conversation budget');
    // Only a contiguous suffix can be replayed as dialogue. Keep recalled
    // prose in chronological order, and never reissue a summarized request.
    const start = boundary(checkpoint, messages.length);
    const offset = indices.findIndex(index => index >= Math.max(start, recentStart));
    const archived = new Set(indices.slice(0, offset));
    const end = indices[offset]!;
    const omitted = (memory.incomplete ? (memory.pending ?? []) : turns.slice(start / 2)).filter(
      turn => Number(turn.id) < end,
    );
    // Reserve the retrieved pairs (already priced by packTurns). Spend
    // spare backlog space on their immediate follow-ups, which can correct
    // the match without repeating its search terms. Keep the newest tail.
    const tail = fitPending(omitted, 3 * budget);
    let pending = tail.pending;
    if (tail.incomplete && archived.size) {
      const older = omitted.slice(0, omitted.length - pending.length);
      const followUps = older.filter(turn => archived.has(Number(turn.id) - 2) && !archived.has(Number(turn.id)));
      const keep = new Set(fitPending([...followUps, ...pending], 3 * budget).pending);
      pending = omitted.filter(turn => archived.has(Number(turn.id)) || keep.has(turn));
    }
    const prefix = live.render({
      checkpoint,
      pending,
      incomplete: memory.incomplete || pending.length < omitted.length,
    });
    const pastObservations = (restored?.observations ?? [])
      .filter(({ turn, tools }) => archived.has(turn) && tools?.length)
      .sort((a, b) => a.turn - b.turn)
      .map(({ turn, tools }) => ({ historicalEvidence: { turn, tools } }));
    const context = prefix ? [prefix] : [];
    if (pastObservations.length) context.push({ role: 'user', content: JSON.stringify({ pastObservations }) });
    return { prefix: context, offset };
  }
  return { restored, memory, projectHistory, live };
}
