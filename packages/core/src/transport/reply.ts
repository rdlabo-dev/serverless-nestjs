import type { StandardSchemaV1 } from '@standard-schema/spec';
import { validateInput } from '../validate.js';
import type { TurnResponse, TokenReport } from './wire.js';
import type { Checkpoint } from '../context/compaction.js';

type Metadata = Pick<TokenReport, 'usage'> & Partial<Pick<TokenReport, 'budget'>> & {
  threadId: string | null;
  checkpoint?: Checkpoint;
};
export type StructuredClientReply<R> = { data: R; meta: Metadata };
export type ReplySchema<R> = StandardSchemaV1<unknown, R> & (
  Extract<R, PromiseLike<unknown> | Function | Date> extends never ? unknown : never
);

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
  schema?: StandardSchemaV1<unknown, unknown>,
): Promise<(TurnResponse & Metadata) | StructuredClientReply<unknown>> {
  if (!record(raw) || !Object.hasOwn(raw, 'data') || !record(raw.meta)) throw new TypeError();
  const { usage, budget, checkpoint, threadId } = raw.meta;
  if (threadId !== null && (typeof threadId !== 'string' || !threadId)) throw new TypeError();
  if (!record(usage)) throw new TypeError();
  const metadata: Metadata = { threadId, usage: { totalTokens: count(usage.totalTokens) } };
  const payload = raw.data;
  if (budget !== undefined) {
    if (!record(budget)) throw new TypeError();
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
  // Confirmation is a control message. It cannot satisfy a business schema.
  if (schema && Object.hasOwn(raw.meta, 'interrupt')) throw new TypeError();
  if (schema) {
    const parsed = await validateInput(schema, payload);
    if (parsed.issues) throw new TypeError();
    const reply = parsed.value;
    if (reply && typeof reply === 'object' && !Array.isArray(reply)) {
      if ('then' in reply && typeof reply.then === 'function') {
        void Promise.resolve(reply).catch(() => undefined);
        throw new TypeError();
      }
      const prototype = Object.getPrototypeOf(reply);
      if (prototype !== Object.prototype && prototype !== null) throw new TypeError();
    }
    return { data: reply, meta: metadata };
  }
  if (!record(payload)) throw new TypeError();
  const { text } = payload;
  if (typeof text !== 'string') throw new TypeError();
  if (Object.hasOwn(raw.meta, 'interrupt')) {
    const value = raw.meta.interrupt;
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
    return { ...metadata, text, threadId, finishReason: 'interrupted', interrupt };
  }
  if (payload.finishReason !== 'completed') throw new TypeError();
  return { ...metadata, text, finishReason: 'completed' };
}
