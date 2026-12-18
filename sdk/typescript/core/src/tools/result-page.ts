import type { z } from 'zod';
import type { CalendarOptions } from './calendar.js';
import { calendarInputs, objectShape, parseArguments, type ToolInput } from './input.js';
import type { ModelSchema } from '../schema.js';
import { policy } from '../wasm.js';

const encoder = new TextEncoder();

export const cursorDescription =
  'Start with null. Pass nextCursor unchanged with identical filters until null. On restart discard earlier excerpts.';
export const cursorLimit = 96;
function shape() {
  return { type: ['string', 'null'], maxLength: cursorLimit, description: cursorDescription };
}
export const pageCursor: ModelSchema & { optional: true } = {
  optional: true,
  '~standard': {
    vendor: 'agent-inside',
    version: 1,
    jsonSchema: { input: shape, output: shape },
    validate(value) {
      return value === undefined || value === null || (typeof value === 'string' && value.length <= cursorLimit)
        ? { value }
        : { issues: [{ message: 'Invalid cursor' }] };
    },
  },
};

/** Call with a freshly authorized JSON result. A cursor identifies content, never access. */
export async function pageToolResult<T>(value: T, cursor?: string | null) {
  const source = JSON.stringify(value);
  if (source === undefined) throw new TypeError('Expected a JSON tool result');
  const bytes = encoder.encode(source);
  if (!cursor && bytes.length <= 8192) return value;

  // Keep no business data between calls. Reordered or changed results start a new sequence.
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const version = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const parsed = cursor ? policy(version + '\n' + cursor).page_cursor(source.length) : NaN;
  const resume = !Number.isNaN(parsed) && source.codePointAt(parsed - 1)! <= 0xffff;
  const start = resume ? parsed : 0;
  // One UTF-16 unit costs at least one byte. Rust reserves space for the envelope.
  const limit = Math.min(source.length, start + 8192);
  const windowEnd = limit < source.length && source.codePointAt(limit - 1)! > 0xffff ? limit + 1 : limit;
  const end = start + policy(source.slice(start, windowEnd)).page_slice(source.length);
  return {
    text: source.slice(start, end),
    nextCursor: end === source.length ? null : version + ':' + end,
    restarted: !!cursor && !resume,
  };
}

// The cursor is transport metadata. Keep it outside the application's schema.
export function pagedInput(schema: ToolInput): ToolInput {
  if (schema['~standard'].vendor === 'zod') {
    const def = (schema as unknown as z.ZodObject).def;
    if (def?.type === 'object' && (def.checks?.length || (def.catchall && def.catchall._zod.def.type !== 'never')))
      throw new TypeError('Use explicit paging for object-wide checks or open schemas');
  }
  function bind(calendar?: CalendarOptions): ToolInput {
    return {
      '~standard': {
        vendor: 'agent-inside',
        version: 1,
        jsonSchema: {
          input(options) {
            const base = objectShape(schema, options.libraryOptions);
            return { ...base, properties: { ...base.properties, cursor: shape() } };
          },
          output() {
            throw new TypeError('Paging describes input only');
          },
        },
        async validate(value) {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            return { issues: [{ message: 'Expected object' }] };
          const { cursor, ...args } = value as Record<string, unknown>;
          const checked = await pageCursor['~standard'].validate(cursor);
          if (checked.issues) return { issues: [{ path: ['cursor'], message: 'Invalid cursor' }] };
          const parsed = await parseArguments(schema, args, calendar);
          if (!parsed.success) return { issues: parsed.issues };
          if (Object.hasOwn(parsed.data, 'cursor')) throw new TypeError('Cursor conflicts with transformed input');
          return { value: { ...parsed.data, cursor: checked.value } };
        },
      },
    };
  }
  const extended = bind();
  calendarInputs.set(extended, bind);
  return extended;
}
