import { tokenCount, reportedCost } from '../usage/cost.js';
// Normalize machine-readable provider signals only. Free-form messages can
// contain user text and must never authorize a replay.
export type FailureReason =
  'context_length_exceeded' | 'rate_limit' | 'transient' | 'authentication' | 'invalid_request';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function providerFailure(error: unknown) {
  const outer = object(error);
  const status = outer.statusCode ?? outer.status;
  const detail = object(outer.error ?? object(outer.data).error);
  const code = detail.code ?? outer.code;
  let reason: FailureReason | undefined;
  if (status === 401 || status === 403 || code === 'invalid_api_key') reason = 'authentication';
  else if (code === 'context_length_exceeded' || code === 'context_window_exceeded') reason = 'context_length_exceeded';
  else if (status === 429 || code === 'rate_limit_exceeded') reason = 'rate_limit';
  else if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    code === 'server_error' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT'
  )
    reason = 'transient';
  else if (status === 400 || status === 422 || code === 'invalid_request_error') reason = 'invalid_request';
  else if (!(typeof status === 'number' && status >= 400) && status !== 'failed' && status !== 'incomplete') return;
  const headers = outer.responseHeaders ?? outer.headers;
  const delay = headers instanceof Headers ? headers.get('retry-after') : object(headers)['retry-after'];
  const seconds = typeof delay === 'string' && delay.trim() ? Number(delay) : NaN;
  const retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
  return {
    status: 'unavailable' as const,
    ...failureUsage(error),
    reason,
    ...(retryAfterMs !== undefined && { retryAfterMs }),
  };
}
// A partial report is a lower bound, independent of retry eligibility.
export function failureUsage(error: unknown) {
  const outer = object(error);
  const usage = object(outer.usage ?? object(outer.data).usage);
  const inputTokens = tokenCount(usage.input_tokens ?? usage.prompt_tokens ?? usage.inputTokens);
  const outputTokens = tokenCount(usage.output_tokens ?? usage.completion_tokens ?? usage.outputTokens);
  const total = tokenCount(usage.total_tokens ?? usage.totalTokens);
  const tokens = total ?? (inputTokens ?? 0) + (outputTokens ?? 0);
  const cost = reportedCost(usage.cost);
  return {
    ...(total === undefined &&
      (inputTokens === undefined || outputTokens === undefined) && { usageStatus: 'unknown' as const }),
    tokens,
    ...(inputTokens !== undefined && { inputTokens }),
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

export function requestFailed(
  error: unknown,
  record: (usage: ReturnType<typeof failureUsage>) => void,
  optional = false,
) {
  const failure = providerFailure(error);
  if (!failure) {
    if (optional) return { status: 'unavailable' as const, reason: undefined, ...failureUsage(error) };
    record(failureUsage(error));
    throw error;
  }
  return failure;
}
