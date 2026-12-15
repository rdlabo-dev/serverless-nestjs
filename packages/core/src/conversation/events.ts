import type { ProgressEvent } from './event-types.js';

/** Live progress within a turn. */
export type ThreadProgress = ProgressEvent;

// Consumption is optional. Work starts immediately, in submission order.
// Events carry no tool arguments, private observations or unreviewed drafts.
export type RunEvent<T> =
  | ThreadProgress
  | { type: 'turn.started'; runId: string; threadId: string | null }
  | { type: 'turn.completed'; runId?: string; turn: T };
export function streamTurn<T>(start: (emit: (event: RunEvent<T>) => void) => Promise<T>) {
  const pending: RunEvent<T>[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let runId: string | undefined;
  const result = start((event) => {
    if (event.type === 'turn.started') runId = event.runId;
    pending.push(event);
    wake?.();
  });
  const finish = () => {
    finished = true;
    wake?.();
  };
  result.then(finish, finish);
  async function* events(): AsyncGenerator<RunEvent<T>> {
    while (!finished || pending.length) {
      if (pending.length) yield pending.shift()!;
      else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
    yield { type: 'turn.completed', turn: await result, runId };
  }
  return { events: events(), result };
}
