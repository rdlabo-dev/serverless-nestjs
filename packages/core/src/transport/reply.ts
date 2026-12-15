import type { StandardSchemaV1 } from '@standard-schema/spec';
import { validateInput } from '../validate.js';
import type { TurnResponse, TokenReport } from './wire.js';
import type { Checkpoint } from '../context/compaction.js';

type Metadata = Partial<TokenReport> & { checkpoint?: Checkpoint };
export type StructuredClientReply<R extends object> = R & Metadata;
// Reject a union if even one branch collides with transport metadata.
type InvalidReply<R> = R extends readonly unknown[] | PromiseLike<unknown> | Function | Date
  ? R
  : Extract<keyof Metadata, keyof R> extends never
    ? never
    : R;
export type ReplySchema<R extends object> = StandardSchemaV1<unknown, R> & ([InvalidReply<R>] extends [never]
  ? unknown
  : never);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TypeError();
  return value;
}

// Validate transport metadata independently of the app's reply schema.
// Clients must never advance a transcript on an incomplete response.
export async function parseReply(
  raw: object,
  schema?: StandardSchemaV1<unknown, object>,
): Promise<(TurnResponse & Metadata) | Metadata> {
  if (!record(raw)) throw new TypeError();
  const { usage, budget, checkpoint, ...payload } = raw;
  const metadata: Metadata = {};
  if (usage !== undefined) {
    if (!record(usage)) throw new TypeError();
    metadata.usage = { totalTokens: count(usage.totalTokens) };
  }
  if (budget !== undefined) {
    if (!record(budget) || !metadata.usage) throw new TypeError();
    metadata.budget = {
      limitTokens: count(budget.limitTokens),
      usedTokens: count(budget.usedTokens),
      remainingTokens: count(budget.remainingTokens),
    };
  }
  if (checkpoint !== undefined) {
    if (!record(checkpoint) || typeof checkpoint.through !== 'string' || typeof checkpoint.summary !== 'string')
      throw new TypeError();
    metadata.checkpoint = { through: checkpoint.through, summary: checkpoint.summary };
  }
  if (schema) {
    const parsed = await validateInput(schema, payload);
    if (parsed.issues) throw new TypeError();
    const reply = parsed.value;
    if (!record(reply)) throw new TypeError();
    if (typeof reply.then === 'function') {
      // A parser may resolve asynchronously but its payload must be a plain record.
      void Promise.resolve(reply).catch(() => undefined);
      throw new TypeError();
    }
    const prototype = Object.getPrototypeOf(reply);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError();
    if ('checkpoint' in reply || 'usage' in reply || 'budget' in reply) throw new TypeError();
    return { ...reply, ...metadata };
  }
  const { text, threadId, finishReason } = payload;
  if (
    typeof text !== 'string' ||
    (threadId !== null && (typeof threadId !== 'string' || !threadId)) ||
    (finishReason !== 'completed' && finishReason !== 'interrupted') ||
    !metadata.usage
  )
    throw new TypeError();
  if (finishReason === 'interrupted') {
    const value = payload.interrupt;
    if (
      threadId === null ||
      !record(value) ||
      typeof value.interruptId !== 'string' ||
      !value.interruptId.trim() ||
      typeof value.summary !== 'string' ||
      !value.summary.trim() ||
      text !== value.summary
    )
      throw new TypeError();
    const interrupt = { summary: value.summary, interruptId: value.interruptId, expiresAt: count(value.expiresAt) };
    return { text, threadId, finishReason, interrupt, ...metadata, usage: metadata.usage } satisfies TurnResponse &
      Metadata;
  }
  return { text, threadId, finishReason, ...metadata, usage: metadata.usage } satisfies TurnResponse & Metadata;
}
