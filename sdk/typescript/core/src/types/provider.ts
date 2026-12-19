import type { ToolCall } from './tool.js';

export type FailureReason =
  | 'context_length_exceeded'
  | 'rate_limit'
  | 'transient'
  | 'authentication'
  | 'invalid_request'
  | 'invalid_response'
  | 'unavailable';

export type Tier = 'routine' | 'reasoning' | 'advanced';

/** Whether a usage figure was reported, estimated or unavailable. */
export type UsageStatus = 'reported' | 'estimated' | 'unknown';

export interface ModelUsage {
  tokens: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  cost?: number;
  usageStatus?: UsageStatus;
}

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
  /** Ordered input copied for an explicitly configured media reviewer only. */
  media?: readonly import('./input.js').InputPart[];
  /**
   * May include app context, a proposal or source text for summary review.
   * Only the automatically supplied recent dialogue for classification is
   * limited to six messages of up to 512 UTF-16 code units each.
   */
  state: Record<string, unknown>;
  /** Questions to answer in one call (difficulty, review, route key, ...). */
  questions: Record<string, ChoiceQuestion>;
}

/** Classification and review decision callback for a provider. */
export type DecisionProvider = (
  input: DecisionInput,
  signal?: AbortSignal,
) => Promise<
  | (ModelUsage & {
      answers: unknown;
      failure?: FailureReason;
      retryAfterMs?: number;
      model?: string;
    })
  | undefined
>;

export type JevDecision = DecisionProvider;

// One inference step. Tokens are charged for every status.
// - 'calls': review one local operation or an eligible batch of parallel reads.
//   Provider-executed calls are recorded separately. A terminal result ends the turn.
// - 'answer': a final answer emitted outside a tool call.
// - 'unavailable': the provider produced no output at all.
export type Inference = ModelUsage &
  (
    | { status: 'unavailable'; reason?: FailureReason; retryAfterMs?: number }
    | { status: 'answer'; answer: unknown }
    | {
        status: 'calls';
        calls: ToolCall[];
        rejection?: 'unavailable' | 'invalid_arguments' | 'multiple_calls';
      }
  );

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

/** Send one model request and report its answer, tool calls or unavailability along with token usage. */
export type StructuredTransport = (
  query: StructuredQuery & {
    model: string;
    signal?: AbortSignal;
    maxOutputTokens?: number;
    maxParallelReads?: number;
  },
  selected?: (name: string) => Promise<void>,
) => Promise<Inference>;
