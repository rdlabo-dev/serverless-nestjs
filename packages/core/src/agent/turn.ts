import { assistantError, errorMessage, type AssistantErrorCode } from '../transport/errors.js';
import type { Sample, TraceEntry } from '../usage/accounting.js';
import type { TurnAccounting } from '../usage/budget.js';

export const FinishReason = Object.freeze({
  Completed: 'completed',
  MaxSteps: 'max_steps',
  BudgetExceeded: 'budget_exceeded',
  Cancelled: 'cancelled',
  Error: 'error',
} as const);
export type FinishReason = (typeof FinishReason)[keyof typeof FinishReason];

export interface Usage {
  /** Total across classification, generation, review, retries and compaction. */
  totalTokens: number;
  /** USD when every charged call is priced, otherwise null. */
  cost: number | null;
  calls: readonly Sample[];
}
export interface Budget {
  limitTokens: number;
  usedTokens: number;
  remainingTokens: number;
}
export type Trace = readonly TraceEntry[];

export interface TurnResponse {
  text: string;
  threadId: string;
  finishReason: 'completed';
  usage: Pick<Usage, 'totalTokens'>;
  budget?: Budget;
}

interface TurnDetails {
  text: string;
  threadId: string;
  usage: Usage;
  budget?: Budget;
  trace: Trace;
  /** Safe JSON for the client. Detailed calls, private state and trace stay on the server. */
  toResponse(): Response;
}
export type Turn<TOutput = string> = TurnDetails &
  (
    | { finishReason: 'completed'; output: TOutput; errorCode?: never }
    | { finishReason: Exclude<FinishReason, 'completed'>; output: undefined; errorCode: AssistantErrorCode }
  );

export function finishTurn(
  threadId: string,
  accounting: TurnAccounting | undefined,
  outcome: { text: string } | { errorCode: AssistantErrorCode; maxStepsReached?: boolean; denial?: Response },
): Turn {
  const { usage, trace = [], budget } = accounting ?? {};
  const balance = budget && {
    limitTokens: budget.limitTokens,
    usedTokens: budget.usedTokens,
    remainingTokens: budget.remaining,
  };
  const details = {
    threadId,
    trace,
    usage: { totalTokens: usage?.tokens ?? 0, cost: usage ? usage.cost : 0, calls: usage?.samples ?? [] },
    ...(balance && { budget: balance }),
  };
  if ('errorCode' in outcome) {
    const { errorCode, denial } = outcome;
    const finishReason =
      errorCode === 'cancelled'
        ? FinishReason.Cancelled
        : errorCode === 'budget_exceeded'
          ? FinishReason.BudgetExceeded
          : outcome.maxStepsReached
            ? FinishReason.MaxSteps
            : FinishReason.Error;
    return {
      ...details,
      finishReason,
      errorCode,
      output: undefined,
      text: errorMessage(errorCode),
      toResponse: () => (denial ? denial.clone() : assistantError(errorCode)),
    };
  }
  const { text } = outcome;
  return {
    ...details,
    text,
    output: text,
    finishReason: FinishReason.Completed,
    toResponse: () =>
      Response.json(
        {
          text,
          threadId,
          finishReason: FinishReason.Completed,
          usage: { totalTokens: details.usage.totalTokens },
          ...(balance && { budget: balance }),
        } satisfies TurnResponse,
        { headers: { 'Cache-Control': 'no-store', 'X-Thread-Id': threadId } },
      ),
  };
}
