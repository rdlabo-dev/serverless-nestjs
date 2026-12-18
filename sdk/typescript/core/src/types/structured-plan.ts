import type { StructuredQuery, Declaration } from './provider.js';
import type { TurnTool } from './turn.js';

export interface StructuredStep {
  readonly abortSignal?: AbortSignal;
  // A nested draft is never dispatched as an action. Only the draft can
  // be regenerated; the tool that supplied its facts is not replayed.
  compose<T>(
    this: void,
    input: unknown[],
    tool: Declaration,
    parse: (args: unknown) => T | undefined,
  ): Promise<T | undefined>;
}

export type DialogueMessage = { role: 'user' | 'assistant'; content: string };
export interface AnswerStep extends StructuredStep {
  // Generate prose from an already completed read. Only the draft is retried.
  answer(
    this: void,
    instructions: string,
    facts: object,
    options?: { includeQuestion?: boolean },
  ): Promise<string | undefined>;
}

type Tool<Context, Reply> = StructuredQuery['tools'][number] &
  TurnTool<Context & AnswerStep, Reply> & { presentation?: boolean };
export interface Selection<Context, Reply> {
  /** Tools offered for this selection. */
  tools: readonly Tool<Context, Reply>[];
  /** Force a call to this tool when the selection is active. */
  required?: string;
  /** Step instructions for this selection; falls back to the plan's. */
  instructions?: string;
  /** Correction appended to the step instructions on retry. */
  retryInstructions?: string;
  /** Model-visible facts sent with this selection. */
  data?: object;
}

export interface StructuredPlan<Context, Reply> extends Selection<Context, Reply> {
  // Complete dialogue including the latest user message. Defaults to the question.
  dialogue?: readonly DialogueMessage[];
  // Only declare authorized, side-effect-free lookups here. A rejected
  // proposal may be reconsidered within this set, never across all tools.
  directReads?: {
    tools: readonly Tool<Context, Reply>[];
    // Topic reads are eligible for repair only within their active selection.
    grouped?: readonly Tool<Context, Reply>[];
    lookupKey?: string;
    guidance?: string;
    instructions?(name: string): string;
  };
  // The default tools remain the fail-closed selection for missing or
  // invalid classifications. Each known value selects its own capabilities.
  branches?: Record<
    string,
    {
      instructions: string;
      choices: Record<string, Selection<Context, Reply> & { description: string }>;
    }
  >;
  /** Per-branch tool selections chosen when every `when` key matches the classification. */
  routes?: readonly (Selection<Context, Reply> & { when: Record<string, string> })[];
  /** Progress callback for the interpret and answer stages. */
  onProgress?(stage: 'interpret' | 'answer'): Promise<void>;
  /** Character limit for evidence drafts and automatically created text replies. @default 1200 */
  maxAnswerLength?: number;
}
