import { record } from '../json.js';
import { objectShape, type ToolInput } from './input.js';
import { bindSchema } from './calendar-schema.js';

export type SchemaView = 'input' | 'model';

// Both adapters describe inputs before server-side transforms.
export function toolSchema(source: ToolInput, view: SchemaView, strict?: boolean) {
  if (source?.['~standard']?.vendor !== 'zod') {
    const parameters = objectShape(source);
    return view === 'input' ? { parameters, strict: false } : modelSchema(parameters, strict);
  }
  const parameters = bindSchema(source)['~standard'].jsonSchema.input({
    target: 'draft-2020-12',
    libraryOptions: {
      override({ zodSchema, jsonSchema }: { zodSchema: { type: string }; jsonSchema: Record<string, unknown> }) {
        // Ordinary z.object strips unknown keys. Keep explicit loose and catchall schemas.
        if (view === 'model' && zodSchema.type === 'object' && jsonSchema.additionalProperties === undefined)
          jsonSchema.additionalProperties = false;
      },
    },
  });
  if (parameters.type !== 'object') throw new TypeError('Expected a Zod object or equivalent Standard Schema for inputSchema');
  return view === 'input' ? { parameters, strict: false } : modelSchema(parameters, strict);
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

// Check field ownership before Standard Schema can strip a conflicting target.
// Leave scalar validation, defaults and transforms to the application's validator.
export function hasUndeclaredFields(root: object, input: unknown): boolean {
  function check(schema: unknown, value: unknown, refs?: Set<string>): boolean {
    if (!record(schema) || (!record(value) && !Array.isArray(value))) return false;
    const ref = schema.$ref;
    if (typeof ref === 'string' && (ref === '#' || ref.startsWith('#/')) && !refs?.has(ref)) {
      let target: unknown = root;
      for (const part of ref.split('/').slice(1)) {
        const key = decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~');
        target = record(target) && Object.hasOwn(target, key) ? target[key] : undefined;
      }
      if (check(target, value, new Set(refs).add(ref))) return true;
    }
    if (Array.isArray(schema.allOf) && schema.allOf.some(branch => check(branch, value, refs))) return true;
    for (const variants of [schema.anyOf, schema.oneOf]) {
      if (Array.isArray(variants) && variants.some(branch => matchesContainer(branch, value) && check(branch, value, refs)))
        return true;
    }
    if (Array.isArray(value)) {
      const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : [];
      return value.some((item, i) => check(prefix[i] ?? schema.items, item));
    }
    const fields = record(schema.properties) ? schema.properties : {};
    return Object.entries(value).some(([key, item]) => {
      if (Object.hasOwn(fields, key)) return check(fields[key], item);
      if (schema.patternProperties) return false;
      return schema.additionalProperties === false || check(schema.additionalProperties, item);
    });
  }
  return check(root, input);
}

// A parser can choose the first matching branch and strip fields from another.
// Require unambiguous keys across candidate branches, including nullable objects.
function matchesContainer(branch: unknown, value: object) {
  if (!record(branch)) return branch !== false;
  if (typeof branch.type === 'string' && branch.type !== (Array.isArray(value) ? 'array' : 'object')) return false;
  if (!record(value) || !record(branch.properties)) return true;
  const required = Array.isArray(branch.required) ? branch.required : [];
  return Object.entries(branch.properties).every(([key, field]) => {
    if (!record(field)) return true;
    if (!Object.hasOwn(value, key)) return !required.includes(key) || Object.hasOwn(field, 'default');
    return !Object.hasOwn(field, 'const') || field.const === value[key];
  });
}
