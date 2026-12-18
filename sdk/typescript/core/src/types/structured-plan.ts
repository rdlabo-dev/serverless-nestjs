import type { StructuredQuery } from './provider.js';
import type { TurnTool } from './turn.js';

export interface StructuredStep {
  readonly abortSignal?: AbortSignal;
}

export type DialogueMessage = { role: 'user' | 'assistant'; content: string };
type Tool<Context> = StructuredQuery['tools'][number] & TurnTool<Context & StructuredStep>;
export interface StructuredPlan<Context> {
  /** Tools offered for this selection. */
  tools: readonly Tool<Context>[];
  /** Step instructions for this turn. */
  instructions?: string;
  // Complete dialogue including the latest user message. Defaults to the question.
  dialogue?: readonly DialogueMessage[];
  // Only declare authorized, side-effect-free lookups here. A rejected
  // proposal may be reconsidered within this set, never across all tools.
  directReads?: {
    tools: readonly Tool<Context>[];
  };
}
