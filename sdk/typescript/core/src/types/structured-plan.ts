import type { StructuredQuery } from './provider.js';
import type { TurnTool } from './turn.js';

export interface StructuredStep {
  readonly abortSignal?: AbortSignal;
}

export type DialogueMessage = { role: 'user' | 'assistant'; content: string };
type Tool<Context, Reply> = StructuredQuery['tools'][number] & TurnTool<Context & StructuredStep, Reply>;
export interface StructuredPlan<Context, Reply> {
  /** Tools offered for this selection. */
  tools: readonly Tool<Context, Reply>[];
  /** Force a call to this tool when the selection is active. */
  required?: string;
  /** Step instructions for this turn. */
  instructions?: string;
  /** Correction appended to the step instructions on retry. */
  retryInstructions?: string;
  /** Model-visible facts sent with this selection. */
  data?: object;
  // Complete dialogue including the latest user message. Defaults to the question.
  dialogue?: readonly DialogueMessage[];
  // Only declare authorized, side-effect-free lookups here. A rejected
  // proposal may be reconsidered within this set, never across all tools.
  directReads?: {
    tools: readonly Tool<Context, Reply>[];
  };
}
