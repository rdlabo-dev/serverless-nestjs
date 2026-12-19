/** Stable machine-readable codes for assistant failures; clients translate these, not messages. */
export const AgentErrorCode = Object.freeze({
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

export type AgentErrorCode = (typeof AgentErrorCode)[keyof typeof AgentErrorCode];

const errors = {
  invalid_request: [400, 'Invalid request.'],
  forbidden: [403, 'Access denied.'],
  method_not_allowed: [405, 'Use POST for assistant requests.'],
  unsupported_media_type: [415, 'Unsupported request or attachment media type.'],
  thread_not_found: [404, 'Thread not found.'],
  thread_conflict: [409, 'Thread already exists.'],
  exhausted: [422, 'Could not complete this request. Please clarify your question.'],
  budget_exceeded: [429, 'The token budget has been exhausted.'],
  budget_busy: [429, 'Another request is holding the available tokens. Please try again shortly.'],
  rate_limited: [429, 'Too many requests. Please try again shortly.'],
  unavailable: [503, 'Assistant unavailable.'],
  cancelled: [499, 'Request cancelled.'],
  internal_error: [500, 'Assistant request failed.'],
} satisfies Record<AgentErrorCode, [number, string]>;

// Only runtime errors may cross the stream boundary. Never relay arbitrary
// response bodies, exception messages or upstream diagnostics.
const codes = new WeakMap<Response, AgentErrorCode>();

/** Return the default display message for an agent error code. */
export function errorMessage(code: AgentErrorCode) {
  return errors[code][1];
}

/** Create a JSON error response with the HTTP status for the code and an optional public message. */
export function agentError(code: AgentErrorCode, message?: string) {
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

export function responseCode(response: Response) {
  return codes.get(response) ?? statusCode(response.status);
}
function statusCode(status: number): AgentErrorCode {
  switch (status) {
    case 403:
      return 'forbidden';
    case 429:
      return 'budget_exceeded';
    case 503:
      return 'unavailable';
    default:
      return 'internal_error';
  }
}

export function streamError(status: number, response?: Response) {
  const code = (response && codes.get(response)) ?? statusCode(status);
  return JSON.stringify({ status, code, message: errors[code][1] });
}
