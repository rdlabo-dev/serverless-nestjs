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
  let reason: FailureReason;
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
  else return;
  const headers = outer.responseHeaders ?? outer.headers;
  const delay = headers instanceof Headers ? headers.get('retry-after') : object(headers)['retry-after'];
  const seconds = typeof delay === 'string' && delay.trim() ? Number(delay) : NaN;
  const retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
  return { status: 'unavailable' as const, tokens: 0, reason, ...(retryAfterMs !== undefined && { retryAfterMs }) };
}

// Unknown exceptions can be application errors. Preserve their original
// cause and let the caller's normal settlement path run.
export function requestFailed(error: unknown) {
  const failure = providerFailure(error);
  if (!failure) throw error;
  return failure;
}
