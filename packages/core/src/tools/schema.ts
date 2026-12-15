import { z } from 'zod';
import { objectShape, type ToolInput } from './input.js';
import { bindSchema } from './calendar-schema.js';

export type SchemaView = 'input' | 'model';

// Both adapters describe inputs before server-side transforms.
export function toolSchema(source: ToolInput, view: SchemaView, strict?: boolean) {
  if (!(source instanceof z.ZodType)) {
    const parameters = objectShape(source);
    return view === 'input' ? { parameters, strict: false } : modelSchema(parameters, strict);
  }
  const schema = bindSchema(source);
  if (!(source instanceof z.ZodObject)) objectShape(source);
  if (view === 'input') return { parameters: z.toJSONSchema(schema, { io: 'input' }), strict: false };
  const input = z.toJSONSchema(schema, {
    io: 'input',
    override({ zodSchema, jsonSchema }) {
      // Ordinary z.object strips unknown keys. Keep the closed model contract
      // while preserving explicit catchall and loose object schemas.
      if (zodSchema instanceof z.ZodObject && jsonSchema.additionalProperties === undefined)
        jsonSchema.additionalProperties = false;
    },
  });
  return modelSchema(input, strict);
}

// JSON Schema describes inputs before defaults are applied. Strict function
// calls must supply those fields explicitly, including inside union branches.
// Keep actual optional inputs optional and validate them on the server.
export function modelSchema(input: object, strict?: boolean) {
  const parameters = structuredClone(input);
  let closed = true;
  function visit(schema: unknown) {
    if (!schema || typeof schema !== 'object') return;
    const node = schema as Record<string, unknown>;
    if (node.type === 'object' || node.properties) {
      const properties = Object.entries(node.properties ?? {});
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      for (const [key, child] of properties) {
        if (child && typeof child === 'object' && Object.hasOwn(child, 'default')) required.add(key);
        if (!required.has(key)) closed = false;
        visit(child);
      }
      if (required.size) node.required = [...required];
      if (node.additionalProperties !== false) closed = false;
    }
    for (const key of ['items', 'additionalProperties', 'not']) visit(node[key]);
    for (const key of ['anyOf', 'oneOf', 'allOf', 'definitions', '$defs', 'prefixItems'])
      if (node[key] && typeof node[key] === 'object') Object.values(node[key]).forEach(visit);
  }
  visit(parameters);
  return { parameters, strict: strict ?? closed };
}
