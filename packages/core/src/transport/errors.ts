/** Stable machine-readable codes for assistant failures; clients translate these, not messages. */
export const AssistantErrorCode = Object.freeze({
  InvalidRequest: 'invalid_request',
  Forbidden: 'forbidden',
  MethodNotAllowed: 'method_not_allowed',
  UnsupportedMediaType: 'unsupported_media_type',
  ThreadNotFound: 'thread_not_found',
  ThreadConflict: 'thread_conflict',
  Exhausted: 'exhausted',
  BudgetExceeded: 'budget_exceeded',
  BudgetBusy: 'budget_busy',
  RateLimited: 'rate_limited',
  Unavailable: 'unavailable',
  Cancelled: 'cancelled',
  Internal: 'internal_error',
} as const);

export type AssistantErrorCode = (typeof AssistantErrorCode)[keyof typeof AssistantErrorCode];

const errors = {
  invalid_request: [400, 'Invalid request.'],
  forbidden: [403, 'Access denied.'],
  method_not_allowed: [405, 'Use POST for assistant requests.'],
  unsupported_media_type: [415, 'Expected a JSON request.'],
  thread_not_found: [404, 'Thread not found.'],
  thread_conflict: [409, 'Thread already exists.'],
  exhausted: [422, 'Could not complete this request. Please clarify your question.'],
  budget_exceeded: [429, 'The token budget has been exhausted.'],
  budget_busy: [429, 'Another request is holding the available tokens. Please try again shortly.'],
  rate_limited: [429, 'Too many requests. Please try again shortly.'],
  unavailable: [503, 'Assistant unavailable.'],
  cancelled: [499, 'Request cancelled.'],
  internal_error: [500, 'Assistant request failed.'],
} satisfies Record<AssistantErrorCode, [number, string]>;

// Only runtime errors may cross the stream boundary. Never relay arbitrary
// response bodies, exception messages or upstream diagnostics.
const codes = new WeakMap<Response, AssistantErrorCode>();

export function errorMessage(code: AssistantErrorCode) {
  return errors[code][1];
}

export function assistantError(code: AssistantErrorCode, message?: string) {
  const [status, fallback] = errors[code];
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (status === 405) headers.set('Allow', 'POST');
  const response = Response.json({ code, message: message ?? fallback }, { status, headers });
  codes.set(response, code);
  return response;
}

export function responseFailure(response: Response) {
  const errorCode = codes.get(response);
  return errorCode && { errorCode, reply: errors[errorCode][1] };
}

export function streamError(status: number, response?: Response) {
  const code =
    (response && codes.get(response)) ??
    (status === 403 ? 'forbidden' : status === 503 ? 'unavailable' : 'internal_error');
  return JSON.stringify({ status, code, message: errors[code][1] });
}
