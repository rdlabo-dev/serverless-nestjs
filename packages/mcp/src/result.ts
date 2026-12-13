import type { CallToolResult } from '@modelcontextprotocol/server';

export function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

// Only the portable operation's public value reaches the protocol. A tool
// cannot supply protocol fields (isError, _meta, content) through its result.
export function result(value: unknown): CallToolResult {
  const json = JSON.stringify(value);
  if (json === undefined) return failure('The tool returned no result.');
  const data = JSON.parse(json);
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : json }],
    ...(data !== null && typeof data === 'object' && !Array.isArray(data) && { structuredContent: data }),
  };
}
