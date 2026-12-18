import { isJson, record } from '../utils/json.js';
import type { ThreadState } from '../conversation/thread-state.js';
import { maxStatements, maxStatementLength } from './retention.js';

// Keep each v1 wire constraint beside the check that enforces it. These shapes
// are fixed at build time. Stored data never supplies a schema or executable code.
interface Field {
  schema: Record<string, unknown>;
  accepts(value: unknown): boolean;
}

function object(fields: Record<string, Field>, optional: string[] = []): Field {
  const entries = Object.entries(fields);
  const properties = Object.fromEntries(entries.map(([key, field]) => [key, field.schema]));
  const required = Object.keys(fields).filter(key => !optional.includes(key));
  return {
    schema: { type: 'object', properties, required, additionalProperties: false },
    accepts(value) {
      return (
        record(value) &&
        Object.keys(value).every(key => Object.hasOwn(fields, key)) &&
        required.every(key => Object.hasOwn(value, key)) &&
        entries.every(
          ([key, field]) =>
            !Object.hasOwn(value, key) ||
            (value[key] === undefined && optional.includes(key)) ||
            field.accepts(value[key]),
        )
      );
    },
  };
}

function list(item: Field, maxItems?: number): Field {
  return {
    schema: { type: 'array', items: item.schema, ...(maxItems !== undefined && { maxItems }) },
    accepts(value) {
      if (!Array.isArray(value) || (maxItems !== undefined && value.length > maxItems)) return false;
      for (const element of value) if (!item.accepts(element)) return false;
      return true;
    },
  };
}

function choice(key: 'anyOf' | 'oneOf', ...fields: Field[]): Field {
  // The interrupt variants are disjoint by state.
  return {
    schema: { [key]: fields.map(field => field.schema) },
    accepts: v => fields.some(f => f.accepts(v)),
  };
}

function literal(value: string | number | boolean): Field {
  return { schema: { type: typeof value, const: value }, accepts: v => v === value };
}

function states(...values: string[]): Field {
  return {
    schema: { type: 'string', enum: values },
    accepts: v => typeof v === 'string' && values.includes(v),
  };
}

function string(minLength = 0, maxLength?: number): Field {
  return {
    schema: { type: 'string', ...(minLength && { minLength }), ...(maxLength && { maxLength }) },
    accepts: v => typeof v === 'string' && v.length >= minLength && (maxLength === undefined || v.length <= maxLength),
  };
}

function formatted(format: string, pattern: RegExp): Field {
  return {
    schema: { type: 'string', format, pattern: pattern.source },
    accepts: v => typeof v === 'string' && pattern.test(v),
  };
}

const uuid = formatted(
  'uuid',
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/,
);
const date = formatted(
  'date',
  /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))$/,
);
const text = string(1);
const count: Field = {
  schema: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  accepts: v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0,
};

const json: Field = { schema: { $ref: '#/$defs/__schema0' }, accepts: isJson };
const fact = { name: text, args: json };
const result = object({ ...fact, result: json });
const tool = choice('anyOf', result, object({ ...fact, error: text }));
const observation = object(
  {
    turn: count,
    role: string(),
    tools: list(tool),
    references: list(json),
  },
  ['role', 'tools', 'references'],
);
const history = object({ messages: list(string()), observations: list(observation) }, ['observations']);
const checkpoint = object(
  {
    through: text,
    summary: text,
    constraints: list(string(1, maxStatementLength), maxStatements),
  },
  ['constraints'],
);
const command = { delegated: literal(true), interruptId: text, name: text, version: text };
const interrupt = choice(
  'oneOf',
  object(
    {
      ...command,
      state: literal('pending'),
      summary: text,
      expiresAt: count,
      budgetScope: text,
      tokenScope: text,
      previewVersion: literal(1),
      resourceVersion: text,
      input: text,
      args: text,
    },
    ['delegated', 'budgetScope', 'tokenScope', 'previewVersion'],
  ),
  object({ ...command, state: literal('claimed'), budgetScope: text, tokenScope: text }, [
    'delegated',
    'budgetScope',
    'tokenScope',
  ]),
  object({ interruptId: text, state: states('completed', 'declined', 'expired', 'invalidated') }),
);
const execution = object(
  {
    attachment: object({ id: uuid, digest: string(64, 64), expiresAt: count }),
    runId: text,
    version: text,
    message: text,
    expiresAt: count,
    totalTokens: count,
    budgetScope: text,
    calendar: object({ today: date, timeZone: text, weekStartsOn: choice('anyOf', literal(0), literal(1)) }),
    facts: list(result),
    replayFrom: count,
    write: object({ name: text, key: text, state: states('claimed', 'completed') }),
  },
  ['attachment', 'budgetScope', 'calendar', 'replayFrom', 'write'],
);
const state = object(
  {
    history,
    recent: list(string()),
    access: string(),
    pending: list(string()),
    checkpoint,
    interrupt,
    execution,
  },
  ['pending', 'checkpoint', 'interrupt', 'execution', 'access'],
);
const wire = object({ schemaVersion: literal(1), state });

export function readSnapshot(value: unknown): ThreadState {
  if (!wire.accepts(value)) throw new TypeError('Invalid thread snapshot');
  return (value as { state: ThreadState }).state;
}

export function snapshotSchema(): Record<string, unknown> {
  return structuredClone({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    ...wire.schema,
    $defs: {
      __schema0: {
        anyOf: [
          { type: 'string' },
          { type: 'number' },
          { type: 'boolean' },
          { type: 'null' },
          { type: 'array', items: json.schema },
          { type: 'object', propertyNames: { type: 'string' }, additionalProperties: json.schema },
        ],
      },
    },
  });
}
