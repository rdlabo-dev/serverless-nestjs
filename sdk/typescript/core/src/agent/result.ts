import type { TurnUsage, UsageRecord } from '../usage/contract.js';
import type { TokenBudget, Interrupt } from '../transport/wire.js';
import type { FinishReason, TraceEntry } from '../conversation/events.js';
import type { JsonBody } from '../transport/projection.js';
import type { AgentErrorCode } from '../transport/errors.js';

export type Usage = Pick<TurnUsage, 'cost' | 'calls' | 'budgetStopped'> & {
  totalTokens: number | null;
  entries: readonly UsageRecord[];
  /** Null if any call omitted its input count. */
  inputTokens: number | null;
  /** Null if any call omitted its output count. */
  outputTokens: number | null;
};

export type Budget = TokenBudget;

/** What every completed turn reports back to the app. */
export interface TurnAccounting<U = TurnUsage> {
  /** Ordered trace of routing decisions, tool dispatches and metered calls. */
  trace: readonly TraceEntry[];
  /** Whole-turn usage including classification, review and rejected attempts. */
  usage: U;
  /** The balance after settlement, when a budget is configured. */
  budget?: TokenBudget;
}

export interface TurnDetails extends TurnAccounting<Usage> {
  /** Original execution ID. Keep server-side for recovery. */
  runId: string;
  text: string;
  threadId: string | null;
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
