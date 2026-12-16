import type { CallToolResult, Tool } from '@modelcontextprotocol/server';

export function publicSchema(shape: Tool['outputSchema'], action: boolean): Tool['outputSchema'] {
  if (!action || !shape) return shape;
  // Nesting under anyOf would rebind references to the receipt root.
  if (/"\$(?:ref|dynamicRef|recursiveRef)":/.test(JSON.stringify(shape))) return;
  if (shape.type !== 'object' || !shape.properties || typeof shape.properties !== 'object' ||
      'status' in shape.properties || Object.keys(shape).some(k =>
        !['$schema', 'type', 'properties', 'required', 'additionalProperties', 'description', 'title'].includes(k))) return;
  return {
    type: 'object',
    anyOf: [
      { ...shape, properties: { ...shape.properties, status: { const: 'completed' } },
        required: [...(Array.isArray(shape.required) ? shape.required : []), 'status'] },
      { properties: { status: { enum: ['confirmation_required', 'completed', 'outcome_unknown'] },
        outputOmitted: { const: true } }, required: ['status'], additionalProperties: false },
    ],
  };
}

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
export function result(value: unknown, legacy = false): CallToolResult {
  const json = JSON.stringify(value, (_, part) => {
    if (typeof part === 'number' && !Number.isFinite(part)) throw new TypeError('Non-finite tool result');
    return part;
  });
  if (json === undefined) return failure('The tool returned no result.');
  const data = JSON.parse(json);
  return {
    content: [{ type: 'text', text: legacy && typeof data === 'string' ? data : json }],
    structuredContent: data,
  };
}
