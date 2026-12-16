import { publicTokenTotal } from '../usage/cost.js';
import { Pause } from '../tools/confirmation.js';
import { failureReason, type FinishReason } from '../agent/turn.js';
import { responseCode, type AgentErrorCode } from '../transport/errors.js';
import { BudgetDenied } from '../transport/http.js';
import { StructuredThreadError } from './thread-error.js';
import { Observation } from './observation.js';
import type { Observer } from './event-types.js';
import type { StreamSignal } from './events.js';

interface Outcome {
  usage: { totalTokens: number | null; budgetStopped?: boolean };
  finishReason?: FinishReason;
  errorCode?: AgentErrorCode;
  maxStepsReached?: boolean;
  reply?: unknown;
}

// Own the entire operation, including the durable write and lock release.
// Returning SSE headers does not end a run.
export async function observeRun<T extends Outcome>(
  observer: Observer | undefined,
  signal: AbortSignal | undefined,
  work: (run: Observation) => Promise<T>,
  stream?: (event: StreamSignal) => void,
  parent?: Observation,
): Promise<T> {
  const run = new Observation(observer, stream, parent);
  const { runId, startedAt } = run;
  run.notify({ type: 'run.started', runId, startedAt });
  let result: T | undefined;
  let errorCode: AgentErrorCode | undefined;
  let interrupted = false;
  try {
    result = await work(run);
    errorCode =
      result.errorCode ??
      run.failure ??
      (result.reply instanceof Response
        ? responseCode(result.reply)
        : result.usage.budgetStopped
          ? 'budget_exceeded'
          : undefined);
    return result;
  } catch (error) {
    if (parent && error instanceof Pause) {
      interrupted = true;
      throw error;
    }
    errorCode = signal?.aborted
      ? 'cancelled'
      : error instanceof StructuredThreadError || error instanceof BudgetDenied
        ? responseCode(error.response)
        : 'internal_error';
    throw error;
  } finally {
    const status =
      interrupted ? 'interrupted' : result?.finishReason ??
      (errorCode ? failureReason(errorCode, result?.maxStepsReached ?? run.maxStepsReached) : 'completed');
    const totalTokens = result
      ? publicTokenTotal(result.usage)
      : run.meter.snapshot().some(entry => entry.unit === 'token' && entry.status === 'unknown')
        ? null : run.tokens;
    const end = run.notify({
      type: 'run.completed',
      runId,
      startedAt,
      status,
      ...(errorCode && { errorCode }),
      durationMs: run.elapsed(),
      totalTokens,
    });
    stream?.(end);
  }
}
