import type { CallToolResult, Tool } from '@modelcontextprotocol/server';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/server/validators/cf-worker';

// Use the SDK's interpreter so validation also works where runtime code generation is disabled.
const validator = new CfWorkerJsonSchemaValidator();

export function outputValidator(schema: Tool['outputSchema']) {
  if (!schema) return;
  const validate = validator.getValidator(schema);
  return (data: unknown) => {
    try {
      return validate(data).valid;
    } catch {
      return false;
    }
  };
}

export function publicSchema(shape: Tool['outputSchema'], action: boolean): Tool['outputSchema'] {
  if (!action || !shape) return shape;
  // Nesting under anyOf would rebind references to the receipt root.
  if (/"\$(?:ref|dynamicRef|recursiveRef)":/.test(JSON.stringify(shape))) return;
  if (
    shape.type !== 'object' ||
    !shape.properties ||
    typeof shape.properties !== 'object' ||
    'status' in shape.properties ||
    Object.keys(shape).some(
      k => !['$schema', 'type', 'properties', 'required', 'additionalProperties', 'description', 'title'].includes(k),
    )
  )
    return;
  return {
    type: 'object',
    anyOf: [
      {
        ...shape,
        properties: { ...shape.properties, status: { const: 'completed' } },
        required: [...(Array.isArray(shape.required) ? shape.required : []), 'status'],
      },
      {
        properties: {
          status: { enum: ['confirmation_required', 'completed', 'outcome_unknown'] },
          outputOmitted: { const: true },
        },
        required: ['status'],
        additionalProperties: false,
      },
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
  return omit(
    output.structuredContent,
    action,
    output.isError
      ? 'Tool error. Check the input schema.'
      : 'Result too large. Narrow the query or request a smaller page.',
  );
}

function omit(data: unknown, action: boolean, message: string): CallToolResult {
  if (action && data && typeof data === 'object' && 'status' in data && data.status === 'completed')
    return result({ status: 'completed', outputOmitted: true });
  return failure(message);
}

export function result(
  value: unknown,
  plainText = false,
  validate?: (data: unknown) => boolean,
  action = false,
): CallToolResult {
  const json = JSON.stringify(value, (_, part) => {
    if (typeof part === 'number' && !Number.isFinite(part)) throw new TypeError('Non-finite tool result');
    return part;
  });
  if (json === undefined) return failure('The tool returned no result.');
  const data = JSON.parse(json);
  // Core checked the host value. JSON serialization can change the advertised shape.
  if (validate && !validate(data)) return omit(data, action, 'Tool result does not match its output schema.');
  return {
    content: [{ type: 'text', text: plainText && typeof data === 'string' ? data : json }],
    structuredContent: data,
  };
}
