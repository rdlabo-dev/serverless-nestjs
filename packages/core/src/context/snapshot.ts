import { storedCheckpoint } from './schema.js';
import { z } from 'zod';
import type { ThreadState } from '../conversation/thread-store.js';
import { restore, compact } from './conversation.js';

const text = z.string().min(1);
const count = z.int().nonnegative();
const json = z.json();
const fact = { name: text, args: json };
const tool = z.union([z.strictObject({ ...fact, result: json }), z.strictObject({ ...fact, error: text })]);
const history = z.strictObject({
  messages: z.array(z.string()),
  observations: z
    .array(
      z.strictObject({
        turn: count,
        role: z.string().optional(),
        tools: z.array(tool).optional(),
        references: z.array(json).optional(),
      }),
    )
    .optional(),
});
const command = { interruptId: text, name: text, version: text };
const interrupt = z.discriminatedUnion('state', [
  z.strictObject({
    ...command,
    state: z.literal('pending'),
    summary: text,
    expiresAt: count,
    resourceVersion: text,
    input: text,
    args: text,
  }),
  z.strictObject({ ...command, state: z.literal('claimed') }),
  z.strictObject({ interruptId: text, state: z.enum(['completed', 'declined', 'expired', 'invalidated']) }),
]);
const execution = z.strictObject({
  runId: text,
  version: text,
  message: text,
  expiresAt: count,
  totalTokens: count,
  budgetScope: text.optional(),
  calendar: z
    .strictObject({ today: z.iso.date(), timeZone: text, weekStartsOn: z.union([z.literal(0), z.literal(1)]) })
    .optional(),
  facts: z.array(z.strictObject({ ...fact, result: json })),
  write: z.strictObject({ name: text, key: text, state: z.enum(['claimed', 'completed']) }).optional(),
});
const wire = z.strictObject({
  schemaVersion: z.literal(1),
  state: z.strictObject({
    history,
    recent: z.array(z.string()),
    pending: z.array(z.string()).optional(),
    checkpoint: storedCheckpoint.optional(),
    interrupt: interrupt.optional(),
    execution: execution.optional(),
  }),
});
export function validateSnapshot(value: unknown): ThreadState {
  const { state } = wire.parse(value);
  const { history, checkpoint, interrupt: i, execution: e } = state;
  const length = history.messages.length;
  const seen = new Set<number>();
  function check(valid: unknown) {
    if (!valid) throw new TypeError('Inconsistent thread snapshot');
  }
  check(length % 2 === 0);
  for (const { turn } of history.observations ?? []) {
    check(turn < length && !seen.has(turn));
    seen.add(turn);
  }
  restore(state);
  const suffix = [...(state.pending ?? []), ...state.recent];
  check(suffix.every((s, i) => compact(s) === history.messages[length - suffix.length + i]));
  if (checkpoint) {
    const at = Number(checkpoint.through);
    check(Number.isSafeInteger(at) && String(at) === checkpoint.through && at >= 0 && at % 2 === 1 && at < length);
  }
  if (i?.state === 'pending') {
    for (const raw of [i.args, i.input]) z.record(z.string(), json).parse(JSON.parse(raw));
    check(!e || (!e.write && i.version === e.version && i.expiresAt === e.expiresAt));
  } else if (i && e) {
    check(e.write?.key === i.interruptId && e.write.state === i.state);
    if (i.state === 'claimed') check(e.version === i.version && e.write?.name === i.name);
  }
  // Preserve every JSON key, including keys skipped by object parsers.
  return (value as { state: ThreadState }).state;
}
// Optional object properties are absent on the wire. Keep array positions
// and non-finite numbers intact so validation can reject lossy conversions.
function omitAbsentFields(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined && !Array.isArray(value)) Reflect.deleteProperty(value, key);
    else omitAbsentFields(item);
  }
}

/** JSON stores keep the opaque storage key outside the versioned payload. */
export const threadSnapshot = {
  schema(): Record<string, unknown> {
    return z.toJSONSchema(wire);
  },
  encode(state: ThreadState): string {
    const envelope = { schemaVersion: 1, state: structuredClone(state) };
    omitAbsentFields(envelope.state);
    validateSnapshot(envelope);
    const data = JSON.stringify(envelope);
    validateSnapshot(JSON.parse(data));
    return data;
  },
  decode(data: string): ThreadState {
    return validateSnapshot(JSON.parse(data));
  },
};
