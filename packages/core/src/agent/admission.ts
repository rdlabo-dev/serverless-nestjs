// Request admission must run after schema validation and before preparing a turn.
export interface WithoutRequest {
  allow?: never;
  schema?: never;
  guard?: never;
  policies?: never;
  onToolError?: never;
}

export function checkNoRequest(options: WithoutRequest) {
  if (options.guard !== undefined || options.policies !== undefined || options.onToolError !== undefined)
    throw new TypeError('Screen policies require a request schema');
  if (options.allow !== undefined || options.schema !== undefined)
    throw new TypeError('Request admission requires a request schema and a screen or HTTP handler');
}
