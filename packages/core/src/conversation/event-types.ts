import type { Tier } from '../routing/route-model.js';
import type { Sample } from '../usage/accounting.js';
import type { FinishReason } from '../agent/turn.js';
import type { AgentErrorCode } from '../transport/errors.js';
export type Step = { runId: string; stepId: number; startedAt: number; parentStepId?: number };
type Timing = Step & { durationMs: number };
export type ToolStatus = 'completed' | 'confirmation_required' | 'proposed' | 'rejected' | 'failed' | 'cancelled';
export type StageStatus = 'completed' | 'failed' | 'cancelled';
export type ProgressEvent = Readonly<
  | (Step & { type: 'route.selected'; difficulty: Tier; selected: Tier })
  | (Step & { type: 'stage.started'; stage: Sample['stage'] })
  | (Timing & { type: 'stage.completed'; stage: Sample['stage']; model?: string; tokens: number; status: StageStatus })
  | (Step & { type: 'tool.started'; name: string })
  | (Timing & { type: 'tool.completed'; name: string; status: ToolStatus })
  | (Step & { type: 'review.completed'; targetStepId: number; verdict: NonNullable<Sample['verdict']> | 'unavailable' })
>;
/** Metadata only. No thread identifiers, inputs, outputs or exception messages. */
export type Rejection = 'unavailable' | 'invalid_arguments' | 'multiple_calls' | 'review_rejected' | 'budget_exceeded';
export type AgentEvent =
  | ProgressEvent
  | Readonly<
      | { type: 'tool.rejected'; runId: string; reason: Rejection }
      | { type: 'interrupt.created'; runId: string }
      | { type: 'interrupt.resolved'; runId: string; resolution: 'approved' | 'declined' | 'expired' | 'invalidated' }
      | { type: 'turn.started'; runId: string; startedAt: number }
      | {
          type: 'turn.completed';
          runId: string;
          startedAt: number;
          durationMs: number;
          status: FinishReason;
          errorCode?: AgentErrorCode;
          totalTokens: number;
        }
    >;
export type Observer = (event: AgentEvent) => void;
export type TraceTiming = Timing & { status: ToolStatus; targetStepId?: number };
