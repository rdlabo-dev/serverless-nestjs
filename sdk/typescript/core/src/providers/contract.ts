import { record } from '../json.js';
import type { ToolCall } from '../tools/call.js';
import type { FailureReason } from './failure.js';

export type Tier = 'routine' | 'reasoning' | 'advanced';

export type UsageStatus = 'reported' | 'estimated' | 'unknown';

export interface ModelUsage {
  tokens: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  cost?: number;
  usageStatus?: UsageStatus;
}

// Copy only accounting fields. Provider payloads can contain private inputs and answers.
export function modelUsage({
  tokens,
  inputTokens,
  cachedInputTokens,
  outputTokens,
  cost,
  usageStatus,
}: ModelUsage): ModelUsage {
  return { tokens, inputTokens, cachedInputTokens, outputTokens, cost, usageStatus };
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
  media?: readonly import('../agent/input.js').InputPart[];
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
// - 'calls': dispatch each offered call in order; an empty list just means
//   the model produced nothing executable and the turn moves to the next step.
//   A terminal tool result ends the turn; other results and rejections are
//   recorded as output items.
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

// Keep rejected calls available for field checks without adding them to history.
export const discardedCalls = new WeakMap<Inference, readonly ToolCall[]>();

export function rejectBatch(result: Inference, raw: readonly unknown[]) {
  const calls: ToolCall[] = [];
  for (const item of raw) {
    if (!record(item) || typeof item.name !== 'string' || typeof item.arguments !== 'string') continue;
    try {
      calls.push({ name: item.name, args: JSON.parse(item.arguments) });
    } catch {
      // A malformed sibling must not hide the other proposals.
    }
  }
  discardedCalls.set(result, calls);
  return result;
}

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
  query: StructuredQuery & {
    model: string;
    signal?: AbortSignal;
    maxOutputTokens?: number;
    maxParallelReads?: number;
  },
  selected?: (name: string) => Promise<void>,
) => Promise<Inference>;
