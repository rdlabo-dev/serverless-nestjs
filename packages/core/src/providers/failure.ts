import type { ModelUsage } from './contract.js';
import policy from '../loop/policy.js';
import { tokenCount, reportedCost } from '../usage/cost.js';
// Normalize machine-readable provider signals only. Free-form messages can
// contain user text and must never authorize a replay.
export type FailureReason =
  'context_length_exceeded' | 'rate_limit' | 'transient' | 'authentication' | 'invalid_request' | 'invalid_response' | 'unavailable';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function providerFailure(error: unknown) {
  const outer = object(error);
  const status = outer.statusCode ?? outer.status;
  const detail = object(outer.error ?? object(outer.data).error);
  const code = detail.code ?? outer.code;
  const reason = policy.failures.find(([, statuses, codes]) =>
    statuses.some(value => value === status) || codes.some(value => value === code),
  )?.[0];
  if (!reason && !(typeof status === 'number' && status >= 400) && status !== 'failed' && status !== 'incomplete') return;
  const headers = outer.responseHeaders ?? outer.headers;
  const delay = headers instanceof Headers ? headers.get('retry-after') : object(headers)['retry-after'];
  const seconds = typeof delay === 'string' && delay.trim() ? Number(delay) : NaN;
  const retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
  return {
    status: 'unavailable' as const,
    ...failureUsage(error),
    reason,
    ...(retryAfterMs !== undefined && Number.isSafeInteger(retryAfterMs) && { retryAfterMs }),
  };
}
export function cachedTokens(usage: Record<string, unknown>) {
  return tokenCount(usage.cachedInputTokens ?? object(usage.input_tokens_details).cached_tokens ??
    object(usage.prompt_tokens_details).cached_tokens ?? object(usage.inputTokenDetails).cacheReadTokens);
}

// A partial report is a lower bound, independent of retry eligibility.
export function failureUsage(error: unknown): ModelUsage {
  const outer = object(error);
  const usage = object(outer.usage ?? object(outer.data).usage);
  const inputTokens = tokenCount(usage.input_tokens ?? usage.prompt_tokens ?? usage.inputTokens);
  const outputTokens = tokenCount(usage.output_tokens ?? usage.completion_tokens ?? usage.outputTokens);
  const cachedInputTokens = cachedTokens(usage);
  const total = tokenCount(usage.total_tokens ?? usage.totalTokens);
  const tokens = total ?? (inputTokens ?? 0) + (outputTokens ?? 0);
  const cost = reportedCost(usage.cost);
  return {
    ...(total === undefined &&
      (inputTokens === undefined || outputTokens === undefined) && { usageStatus: 'unknown' as const }),
    tokens,
    ...(inputTokens !== undefined && { inputTokens }),
    ...(cachedInputTokens !== undefined && { cachedInputTokens }),
    ...(outputTokens !== undefined && { outputTokens }),
    ...(cost !== undefined && { cost }),
  };
}

// Unknown exceptions can be application errors. Preserve their original
// cause and let the caller's normal settlement path run.
export class FailedDecision {
  readonly answers = undefined;
  readonly tokens: number;
  readonly usage;
  constructor(
    error: unknown,
    readonly model: string,
  ) {
    this.usage = failureUsage(error);
    this.tokens = this.usage.tokens;
  }
}

export function requestFailed(error: unknown, record: (usage: ReturnType<typeof failureUsage>) => void) {
  const failure = providerFailure(error);
  if (!failure) {
    record(failureUsage(error));
    throw error;
  }
  return failure;
}
