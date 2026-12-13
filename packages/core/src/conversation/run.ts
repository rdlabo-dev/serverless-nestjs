import { failureReason, type FinishReason } from '../agent/turn.js';
import { responseFailure, type AgentErrorCode } from '../transport/errors.js';
import { BudgetDenied } from '../transport/http.js';
import { StructuredThreadError } from './thread-error.js';
import { Observation } from './observation.js';
import type { Observer, ProgressEvent } from './event-types.js';

interface Outcome {
  usage: { totalTokens: number; budgetStopped?: boolean };
  finishReason?: FinishReason;
  errorCode?: AgentErrorCode;
  maxStepsReached?: boolean;
  reply?: unknown;
}

function failure(response: Response) {
  return (
    responseFailure(response)?.errorCode ??
    (response.status === 429 ? 'budget_exceeded' : response.status === 403 ? 'forbidden' : 'internal_error')
  );
}

// Own the entire operation, including the durable write and lock release.
// Returning SSE headers does not end a run.
export async function observeRun<T extends Outcome>(
  observer: Observer | undefined,
  signal: AbortSignal | undefined,
  work: (run: Observation) => Promise<T>,
  stream?: (event: ProgressEvent) => void,
): Promise<T> {
  const run = new Observation(observer, stream);
  const { runId, startedAt } = run;
  run.notify({ type: 'turn.started', runId, startedAt });
  let result: T | undefined;
  let errorCode: AgentErrorCode | undefined;
  try {
    result = await work(run);
    errorCode =
      result.errorCode ??
      run.failure ??
      (result.reply instanceof Response
        ? failure(result.reply)
        : result.usage.budgetStopped
          ? 'budget_exceeded'
          : undefined);
    return result;
  } catch (error) {
    errorCode = signal?.aborted
      ? 'cancelled'
      : error instanceof StructuredThreadError || error instanceof BudgetDenied
        ? failure(error.response)
        : 'internal_error';
    throw error;
  } finally {
    const status =
      result?.finishReason ??
      (errorCode ? failureReason(errorCode, result?.maxStepsReached ?? run.maxStepsReached) : 'completed');
    run.notify({
      type: 'turn.completed',
      runId,
      startedAt,
      status,
      ...(errorCode && { errorCode }),
      durationMs: run.elapsed(),
      totalTokens: result?.usage.totalTokens ?? run.tokens,
    });
  }
}
