import type { Interrupt } from '../transport/wire.js';
import type { PreviewReview } from './preview.js';

export interface InterruptDecision {
  readonly interruptId: string;
  readonly approved: boolean;
}

/** Enable at least one durable capability with a shared version and lifetime. */
export type ExecutionConfig = (
  | { readonly checkpoints: true; readonly interrupts?: boolean }
  | { readonly interrupts: true; readonly checkpoints?: boolean }
) & {
  /** Change on incompatible handler or schema updates. */
  readonly version: string;
  readonly ttlMs?: number;
  /** Require a valid preview and human confirmation for every action. */
  readonly requireApproval?: boolean;
  /** Optional host model review. Continuing never satisfies human approval. */
  readonly reviewPreview?: PreviewReview;
};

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
