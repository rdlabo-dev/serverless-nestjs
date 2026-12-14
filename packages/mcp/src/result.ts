import type { CallToolResult } from '@modelcontextprotocol/server';

export function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

// Only the portable operation's public value reaches the protocol. A tool
// cannot supply protocol fields (isError, _meta, content) through its result.
export function bounded(output: CallToolResult, maxBytes: number, action: boolean): CallToolResult {
  if (new TextEncoder().encode(JSON.stringify(output)).length <= maxBytes) return output;
  if (
    action &&
    output.structuredContent &&
    typeof output.structuredContent === 'object' &&
    'status' in output.structuredContent &&
    output.structuredContent.status === 'completed'
  )
    return result({ status: 'completed', outputOmitted: true });
  if (output.isError) return failure('Tool error. Check the input schema.');
  return failure('Result too large. Narrow the query or request a smaller page.');
}
export function result(value: unknown): CallToolResult {
  const json = JSON.stringify(value);
  if (json === undefined) return failure('The tool returned no result.');
  const data = JSON.parse(json);
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : json }],
    ...(data !== null && typeof data === 'object' && !Array.isArray(data) && { structuredContent: data }),
  };
}
