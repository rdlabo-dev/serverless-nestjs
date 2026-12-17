import type { AgentEvent, EventMetadata, ProgressEvent } from './event-types.js';

/** Live progress within a turn. */
export type ThreadProgress = (ProgressEvent | Readonly<{ type: 'text.delta'; text: string }>) & EventMetadata;

// Consumption is optional. Work starts immediately, in submission order.
// Events carry no tool arguments, private observations or unreviewed drafts.
type Live = ThreadProgress | (EventMetadata & { type: 'run.started'; threadId: string | null });
export type StreamSignal = Live | Extract<AgentEvent, { type: 'run.completed' }>;
export type StreamEvent<T> = Live | (EventMetadata & { type: 'run.completed'; result: T });
export function streamTurn<T>(start: (emit: (event: StreamSignal) => void) => Promise<T>) {
  const pending: StreamEvent<T>[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let end: EventMetadata | undefined;
  const result = start((event) => {
    if (event.type === 'run.completed') {
      const { runId, rootRunId, sequence, timestamp } = event;
      end = { runId, rootRunId, sequence, timestamp };
      return;
    }
    pending.push(event);
    wake?.();
  });
  const finish = () => {
    finished = true;
    wake?.();
  };
  result.then((turn) => {
    // Preflight errors have a result ID but never enter the run lifecycle.
    if (!end && turn && typeof turn === 'object' && 'runId' in turn && typeof turn.runId === 'string') {
      const { runId } = turn;
      end = { runId, rootRunId: runId, sequence: 1, timestamp: Date.now() };
    }
    finish();
  }, finish);
  async function* events(): AsyncGenerator<StreamEvent<T>> {
    while (!finished || pending.length) {
      if (pending.length) yield pending.shift()!;
      else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
    const turn = await result;
    if (!end) throw new Error('Missing run completion');
    yield Object.freeze({ type: 'run.completed' as const, result: turn, ...end });
  }
  return { events: events(), result };
}
