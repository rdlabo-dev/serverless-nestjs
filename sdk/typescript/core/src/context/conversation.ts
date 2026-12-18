import { jsonBytes } from './outputs.js';
import { batchSources } from './retention.js';
import { liveHistory } from './live-history.js';
import { planCompaction, fitPending } from './compaction.js';
import type { Checkpoint, CompactionOptions } from './compaction.js';
import { indexObservations, type PackedTurns } from './history.js';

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

// Keep only a suffix of complete, dated observations. References stay app-only.
export function pastEvidence(rows: (Observation & { turn: number })[], budget = 8192, selected?: Set<number>) {
  const pastObservations = [];
  let used = jsonBytes({ pastObservations: [] });
  // Retain the structured path's 4 KiB target, permitting a larger latest observation.
  for (const { turn, tools } of rows.filter(row => row.tools?.length).sort((a, b) => b.turn - a.turn)) {
    if (selected && !selected.has(turn)) continue;
    const row = { historicalEvidence: { turn, tools } };
    used += jsonBytes(row) + (pastObservations.length ? 1 : 0);
    if (selected && used > budget) return;
    if (!selected && used > Math.min(budget, pastObservations.length ? 4096 : 8192)) break;
    pastObservations.push(row);
  }
  if (pastObservations.length)
    return {
      role: 'user' as const,
      content: JSON.stringify({ pastObservations: pastObservations.reverse() }),
    };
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
      users: memory.batch.ids.map(id => messages[Number(id) - 1]!),
      countTokens: compaction?.countTokens,
    });
  const live = liveHistory();
  const recentStart = Math.max(
    boundary(memory.checkpoint, messages.length),
    messages.length - 2 * Math.ceil(count / 2),
  );
  const dialogueStart = (checkpoint?: Checkpoint, search = false) =>
    Math.max(boundary(checkpoint, messages.length), search && !memory.incomplete ? 0 : recentStart);
  function projectHistory(first: number, packedBytes: number, checkpoint?: Checkpoint, recalled?: Set<number>) {
    const start = memory.incomplete ? recentStart : boundary(checkpoint, messages.length);
    const omitted = turns.slice(start / 2, first / 2);
    const tail = fitPending(omitted, 3 * budget);
    // An explicit recall policy may have reserved space for a non-contiguous match.
    const pending =
      recalled && tail.incomplete
        ? omitted.filter((turn, i) => i >= omitted.length - tail.pending.length || recalled.has(Number(turn.id)))
        : tail.pending;
    const prefix = live.render({
      checkpoint,
      pending,
      incomplete: memory.incomplete || pending.length < omitted.length,
    });
    const evidence = pastEvidence(
      (restored?.observations ?? []).filter(row => row.turn < first && (!memory.incomplete || row.turn >= recentStart)),
      budget - packedBytes,
      recalled,
    );
    const context = prefix ? [prefix] : [];
    if (evidence) context.push(evidence);
    return context;
  }
  return { restored, memory, projectHistory, live, recentStart, dialogueStart };
}
