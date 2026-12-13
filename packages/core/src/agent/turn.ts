import type { Interrupt } from '../tools/confirmation.js';
import { agentError, errorMessage, type AgentErrorCode } from '../transport/errors.js';
import type { TurnUsage, TraceEntry } from '../usage/accounting.js';
import type { TokenBudget, TurnAccounting } from '../usage/budget.js';

export const FinishReason = Object.freeze({
  Completed: 'completed',
  Interrupted: 'interrupted',
  MaxSteps: 'max_steps',
  BudgetExceeded: 'budget_exceeded',
  Cancelled: 'cancelled',
  Error: 'error',
} as const);
export type FinishReason = (typeof FinishReason)[keyof typeof FinishReason];

export type Usage = Pick<TurnUsage, 'totalTokens' | 'cost' | 'calls'>;
export type Budget = TokenBudget;
export type Trace = readonly TraceEntry[];

export type TurnResponse = {
  text: string;
  threadId: string;
  usage: Pick<Usage, 'totalTokens'>;
  budget?: Budget;
} & ({ finishReason: 'completed' } | { finishReason: 'interrupted'; interrupt: Interrupt });

export interface TurnDetails {
  /** Original execution ID. Keep server-side for recovery. */
  runId: string;
  text: string;
  threadId: string;
  usage: Usage;
  budget?: Budget;
  trace: Trace;
  /** Safe JSON for the client. Detailed calls, private state and trace stay on the server. */
  toResponse(): Response;
}
export type Turn<T = never> = TurnDetails &
  (
    | ({ finishReason: 'completed'; errorCode?: never } & ([T] extends [never] ? {} : { output: T }))
    | { finishReason: 'interrupted'; interrupt: Interrupt; errorCode?: never }
    | { finishReason: Exclude<FinishReason, 'completed' | 'interrupted'>; errorCode: AgentErrorCode }
  );

export function failureReason(code: AgentErrorCode, maxStepsReached = false) {
  if (code === 'cancelled') return FinishReason.Cancelled;
  if (code === 'budget_exceeded') return FinishReason.BudgetExceeded;
  return maxStepsReached ? FinishReason.MaxSteps : FinishReason.Error;
}

export function finishTurn(
  threadId: string,
  accounting: TurnAccounting | undefined,
  outcome:
    | { interrupt: Interrupt }
    | { text: string; structured?: { data: unknown } }
    | { errorCode: AgentErrorCode; maxStepsReached?: boolean; denial?: Response },
): Turn {
  const { usage, trace = [], budget } = accounting ?? {};
  const balance = budget && {
    limitTokens: budget.limitTokens,
    usedTokens: budget.usedTokens,
    remainingTokens: budget.remainingTokens,
  };
  const details = {
    runId: crypto.randomUUID(),
    threadId,
    trace,
    usage: { totalTokens: usage?.totalTokens ?? 0, cost: usage ? usage.cost : 0, calls: usage?.calls ?? [] },
    ...(balance && { budget: balance }),
  };
  if ('errorCode' in outcome) {
    const { errorCode, denial } = outcome;
    const finishReason = failureReason(errorCode, outcome.maxStepsReached);
    return {
      ...details,
      finishReason,
      errorCode,
      text: errorMessage(errorCode),
      toResponse: () => (denial ? denial.clone() : agentError(errorCode)),
    };
  }
  if ('interrupt' in outcome) {
    const interrupt = Object.freeze(outcome.interrupt);
    return {
      ...details,
      finishReason: 'interrupted',
      text: interrupt.summary,
      interrupt,
      toResponse: () =>
        Response.json(
          {
            text: interrupt.summary,
            threadId,
            finishReason: 'interrupted',
            interrupt,
            usage: { totalTokens: details.usage.totalTokens },
            ...(balance && { budget: balance }),
          } satisfies TurnResponse,
          { headers: { 'Cache-Control': 'no-store', 'X-Thread-Id': threadId } },
        ),
    };
  }
  const { text, structured } = outcome;
  return {
    ...details,
    text,
    ...(structured && { output: structured.data }),
    finishReason: FinishReason.Completed,
    toResponse: () =>
      Response.json(
        {
          text: structured ? '' : text,
          threadId,
          finishReason: FinishReason.Completed,
          usage: { totalTokens: details.usage.totalTokens },
          ...(balance && { budget: balance }),
        } satisfies TurnResponse,
        { headers: { 'Cache-Control': 'no-store', 'X-Thread-Id': threadId } },
      ),
  };
}
