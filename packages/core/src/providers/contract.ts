import type { FailureReason } from './failure.js';

export type Tier = 'routine' | 'reasoning' | 'advanced';

export type UsageStatus = 'reported' | 'estimated' | 'unknown';

/** A multiple-choice question with an explicit set of allowed answers. */
export interface ChoiceQuestion<Key extends string = string> {
  type: 'choice';
  /** What to decide, without domain hints the state does not carry. */
  instructions: string;
  /** Allowed answers with the criterion for each key. */
  criteria: Record<Key, string>;
}

/** Context and questions for a single classification or review. */
export interface DecisionInput {
  /**
   * May include app context, a proposal or source text for summary review.
   * Only the automatically supplied recent dialogue for classification is
   * limited to six messages of up to 512 UTF-16 code units each.
   */
  state: Record<string, unknown>;
  /** Questions to answer in one call (difficulty, review, route key, ...). */
  questions: Record<string, ChoiceQuestion>;
}

export type JevDecision = (input: DecisionInput, signal?: AbortSignal) => Promise<
  | {
      answers: unknown;
      tokens: number;
      usageStatus?: UsageStatus;
      cost?: number;
      inputTokens?: number;
      outputTokens?: number;
      model?: string;
    }
  | undefined
>;

// The call a tool may execute: name and validated arguments, with the
// provider call id when one was issued.
export interface ToolCall {
  name: string;
  args: unknown;
  id?: string;
  // Adapters mark a call the provider's own validation rejected; the loop
  // records it as 'invalid' output and never executes it.
  invalid?: boolean;
  // A call the provider already executed server-side; the loop records its
  // output and never runs the local tool again. `result` carries the
  // provider's own output when the adapter captured one; `error` carries a
  // provider-side failure (AI SDK reports those as `tool-error` parts in
  // `content`, not in `toolResults`).
  providerExecuted?: boolean;
  result?: unknown;
  error?: string;
}

// One inference step. Tokens are charged for every status.
// - 'calls': dispatch each offered call in order; an empty list just means
//   the model produced nothing executable and the turn moves to the next step.
//   A terminal tool result ends the turn; other results and rejections are
//   recorded as output items.
// - 'answer': a final answer emitted outside a tool call.
// - 'unavailable': the provider produced no output at all.
export type Inference =
  | { status: 'unavailable'; tokens: number; reason?: FailureReason; retryAfterMs?: number }
  | { status: 'answer'; tokens: number; answer: unknown }
  | {
      status: 'calls';
      tokens: number;
      calls: ToolCall[];
      rejection?: 'unavailable' | 'invalid_arguments' | 'multiple_calls';
    };

export interface Declaration {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
}

export interface StructuredQuery {
  input: unknown[];
  tools: readonly Declaration[];
  required?: string;
}

export type StructuredTransport = (
  query: StructuredQuery & { model: string; signal?: AbortSignal; maxOutputTokens?: number; maxParallelReads?: number },
  selected?: (name: string) => Promise<void>,
) => Promise<
  Inference & {
    usageStatus?: UsageStatus;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    cost?: number;
  }
>;
