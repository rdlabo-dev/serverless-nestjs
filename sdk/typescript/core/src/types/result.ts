import type { TurnUsage, UsageRecord } from './usage.js';
import type { TokenBudget, Interrupt } from './wire.js';
import type { FinishReason, TraceEntry } from './events.js';
import type { JsonBody } from '../transport/projection.js';
import type { AgentErrorCode } from '../transport/errors.js';

/** Calls and charges for the whole run, including review and retries. Incomplete totals are null. */
export type Usage = Pick<TurnUsage, 'cost' | 'calls' | 'budgetStopped'> & {
  totalTokens: number | null;
  entries: readonly UsageRecord[];
  /** Null if any call omitted its input count. */
  inputTokens: number | null;
  /** Null if any call omitted its output count. */
  outputTokens: number | null;
};

/** Token limit, settled usage and remaining balance for the account. */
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
type PublicResponse = {
  /** Convert the turn result to an HTTP response. */
  toResponse(): Response;
};
export type Projection<T, B> = { serialize: (output: T) => B & JsonBody<B> };
type Completed<T> = [T] extends [never]
  ? PublicResponse
  : {
      output: T;
      /** Project structured output before returning it in an HTTP response. */
      toResponse<B>(options: Projection<T, B>): Response;
    };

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
/** Inspect finishReason to distinguish a completed reply, a pending decision or a stopped run. */
export type RunResult<T = never> = Result<Completed<T>>;
