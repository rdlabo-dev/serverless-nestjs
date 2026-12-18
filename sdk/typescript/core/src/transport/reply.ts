import { isNonArrayObject } from '../utils/json.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { validateDisplay } from '../tools/preview.js';
import { validateInput } from '../utils/validate.js';
import type { ClientResult, ResponseMetadata } from '../types/wire.js';

export type ReplySchema<R> = StandardSchemaV1<unknown, R> &
  (Extract<R, PromiseLike<unknown> | CallableFunction | NewableFunction | Date> extends never ? unknown : never);

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TypeError();
  return value;
}

// Validate transport metadata independently of the app's reply schema.
// Clients must never advance a transcript on an incomplete response.
export async function parseReply(
  raw: object,
  schema?: StandardSchemaV1<unknown, unknown>,
): Promise<ClientResult<unknown>> {
  if (!isNonArrayObject(raw) || !Object.hasOwn(raw, 'data') || !isNonArrayObject(raw.meta)) throw new TypeError();
  const { usage, budget, checkpoint, threadId } = raw.meta;
  if (threadId !== null && (typeof threadId !== 'string' || !threadId.trim())) throw new TypeError();
  if (!isNonArrayObject(usage)) throw new TypeError();
  const metadata: ResponseMetadata = {
    threadId,
    usage: { totalTokens: usage.totalTokens === null ? null : count(usage.totalTokens) },
  };
  const payload = raw.data;
  if (budget !== undefined) {
    if (!isNonArrayObject(budget)) throw new TypeError();
    metadata.budget = {
      limitTokens: count(budget.limitTokens),
      usedTokens: count(budget.usedTokens),
      remainingTokens: count(budget.remainingTokens),
    };
  }
  if (checkpoint !== undefined) {
    if (
      !isNonArrayObject(checkpoint) ||
      typeof checkpoint.through !== 'string' ||
      typeof checkpoint.summary !== 'string'
    )
      throw new TypeError();
    metadata.checkpoint = { through: checkpoint.through, summary: checkpoint.summary };
  }
  if (Object.hasOwn(raw.meta, 'interrupt')) {
    if (!isNonArrayObject(payload) || Object.keys(payload).length !== 1 || checkpoint !== undefined)
      throw new TypeError();
    const { text } = payload;
    const value = raw.meta.interrupt;
    if (threadId === null || !isNonArrayObject(value)) throw new TypeError();
    const { interruptId, expiresAt, title, ...fields } = value;
    if (title !== undefined && (typeof title !== 'string' || !title.trim())) throw new TypeError();
    if (typeof interruptId !== 'string' || !interruptId.trim() || text !== fields.summary) throw new TypeError();
    const { summary, changes, warnings } = validateDisplay({ changes: {}, ...fields });
    const interrupt = {
      interruptId,
      expiresAt: count(expiresAt),
      summary,
      ...(title && { title }),
      ...('changes' in fields && { changes }),
      ...(warnings && { warnings }),
    };
    return { meta: { ...metadata, threadId }, finishReason: 'interrupted', interrupt };
  }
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
    return { finishReason: 'completed', data: reply, meta: metadata };
  }
  if (!isNonArrayObject(payload)) throw new TypeError();
  const { text } = payload;
  if (typeof text !== 'string') throw new TypeError();
  if (payload.finishReason !== 'completed') throw new TypeError();
  return { meta: metadata, data: { text }, finishReason: 'completed' };
}
