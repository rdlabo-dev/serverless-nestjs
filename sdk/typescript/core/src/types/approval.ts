import type { Interrupt } from './wire.js';
import type { PreviewReview } from '../tools/preview.js';

export interface InterruptDecision {
  readonly interruptId: string;
  readonly approved: boolean;
}

export type ExecutionConfig = {
  /** Persist intermediate results for recovery. */
  readonly checkpoints?: true;
  /** Change on incompatible handler or schema updates. */
  readonly version: string;
  readonly ttlMs?: number;
  /** Require a valid preview and human confirmation for every action. */
  readonly requireApproval?: boolean;
  /** Optional host model review. Continuing never satisfies human approval. */
  readonly reviewPreview?: PreviewReview;
};

export type ExecutionMode = ExecutionConfig & { readonly interrupts?: boolean };

export interface Pending extends Interrupt {
  delegated?: true;
  name: string;
  version: string;
  budgetScope?: string;
  tokenScope?: string;
  previewVersion?: 1;
  resourceVersion: string;
  input: string;
  args: string;
}
