import type { Tier } from '../providers/contract.js';
import type { Sample, UsageRecord } from '../usage/contract.js';
import type { AgentErrorCode } from '../transport/errors.js';
import type { ToolStatus } from '../tools/outcomes.js';

export const FinishReason = Object.freeze({
  Completed: 'completed',
  Interrupted: 'interrupted',
  MaxSteps: 'max_steps',
  BudgetExceeded: 'budget_exceeded',
  Cancelled: 'cancelled',
  Error: 'error',
} as const);
export type FinishReason = (typeof FinishReason)[keyof typeof FinishReason];

export type Step = { runId: string; stepId: number; startedAt: number; parentStepId?: number };
type Timing = Step & { durationMs: number };
export type StageStatus = 'completed' | 'failed' | 'cancelled';
export type ProgressEvent = Readonly<
  | (Step & { type: 'route.selected'; difficulty: Tier; selected: Tier })
  | (Step & { type: 'stage.started'; stage: Sample['stage'] })
  | (Timing & {
      type: 'stage.completed';
      stage: Sample['stage'];
      model?: string;
      tokens: number;
      status: StageStatus;
    })
  | (Step & { type: 'tool.started'; name: string; title?: string })
  | (Timing & { type: 'tool.completed'; name: string; title?: string; status: ToolStatus })
  | (Step & {
      type: 'review.completed';
      targetStepId: number;
      verdict: NonNullable<Sample['verdict']> | 'unavailable';
    })
>;
/** Metadata only. No thread identifiers, inputs, outputs or exception messages. */
export type Rejection = 'unavailable' | 'invalid_arguments' | 'multiple_calls' | 'review_rejected' | 'budget_exceeded';
export interface EventMetadata {
  readonly runId: string;
  readonly rootRunId: string;
  readonly parentRunId?: string;
  readonly sequence: number;
  readonly timestamp: number;
}
export type AgentEvent = EventMetadata & EventBody;
export type EventBody =
  | ProgressEvent
  | Readonly<
      | { type: 'usage.recorded'; runId: string; entry: UsageRecord }
      | { type: 'tool.rejected'; runId: string; reason: Rejection }
      | { type: 'interrupt.created'; runId: string }
      | {
          type: 'interrupt.resolved';
          runId: string;
          resolution: 'approved' | 'declined' | 'expired' | 'invalidated';
        }
      | { type: 'run.started'; runId: string; startedAt: number }
      | {
          type: 'run.completed';
          runId: string;
          startedAt: number;
          durationMs: number;
          status: FinishReason;
          errorCode?: AgentErrorCode;
          totalTokens: number | null;
        }
    >;
export type Observer = (event: AgentEvent) => void;
export type TraceTiming = Timing & { status: ToolStatus; targetStepId?: number };

export type TraceEntry = TraceTiming &
  (
    | { stage: 'route'; difficulty: Tier; selected: Tier; confidence?: number }
    | { stage: 'tool' | 'constraint'; name: string }
    | (Readonly<Sample> & {
        readonly compaction?: ReturnType<typeof import('../context/compaction.js').measureHandoff>;
      })
  );

/** Live progress within a turn. */
export type ThreadProgress = ProgressEvent & EventMetadata;

// Events carry no tool arguments, private observations or unreviewed drafts.
type Live = ThreadProgress | (EventMetadata & { type: 'run.started'; threadId: string | null });
export type StreamSignal = Live | Extract<AgentEvent, { type: 'run.completed' }>;
export type StreamEvent<T> = Live | (EventMetadata & { type: 'run.completed'; result: T });
