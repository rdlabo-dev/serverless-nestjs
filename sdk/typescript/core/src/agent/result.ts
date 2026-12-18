import type { TurnUsage, UsageRecord } from '../usage/contract.js';
import type { TokenBudget, TurnAccounting } from '../usage/budget.js';
import type { JsonBody } from '../transport/projection.js';
import type { Interrupt } from '../tools/confirmation.js';
import type { AgentErrorCode } from '../transport/errors.js';

export const FinishReason = Object.freeze({
  Completed: 'completed',
  Interrupted: 'interrupted',
  MaxSteps: 'max_steps',
  BudgetExceeded: 'budget_exceeded',
  Cancelled: 'cancelled',
  Error: 'error',
} as const);
export type FinishReason = (typeof FinishReason)[keyof typeof FinishReason];

export type Usage = Pick<TurnUsage, 'cost' | 'calls' | 'budgetStopped'> & {
  totalTokens: number | null;
  entries: readonly UsageRecord[];
  /** Null if any call omitted its input count. */
  inputTokens: number | null;
  /** Null if any call omitted its output count. */
  outputTokens: number | null;
};

export type Budget = TokenBudget;
export type Trace = TurnAccounting['trace'];

export interface TurnDetails {
  /** Original execution ID. Keep server-side for recovery. */
  runId: string;
  text: string;
  threadId: string | null;
  usage: Usage;
  budget?: Budget;
  trace: Trace;
}
type PublicResponse = { toResponse(): Response };
export type Projection<T, B> = { serialize: (output: T) => B & JsonBody<B> };
type Completed<T> = [T] extends [never]
  ? PublicResponse
  : { output: T; toResponse<B>(options: Projection<T, B>): Response };

type Result<Success> = TurnDetails &
  (
    | ({ finishReason: 'completed'; errorCode?: never } & Success)
    | ({
        finishReason: 'interrupted';
        threadId: string;
        interrupt: Interrupt;
        errorCode?: never;
      } & PublicResponse)
    | ({
        finishReason: Exclude<FinishReason, 'completed' | 'interrupted'>;
        errorCode: AgentErrorCode;
      } & PublicResponse)
  );
export type RunResult<T = never> = Result<Completed<T>>;
// A request handler already has a configured public reply projection.
export type RequestTurn<T> = Result<{ output: T } & PublicResponse>;
