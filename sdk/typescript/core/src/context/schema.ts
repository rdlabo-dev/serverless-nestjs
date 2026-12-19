import { offeredChoices } from './choices.js';
import { z } from 'zod';
import { maxBatchTurns, maxSummaryLength } from './compaction.js';
import { maxStatements, maxStatementLength } from './retention.js';

/** Trusted storage only. The host must match through to an authorized reply. */
export const storedCheckpoint = z.strictObject({
  through: z.string().min(1),
  summary: z.string().min(1),
  constraints: z.array(z.string().min(1).max(maxStatementLength)).max(maxStatements).optional(),
});

// Keep Zod outside the context entry so plain transcript clients do not load it.
/** Build validators for conversation memory with application-defined ID and text limits. */
export function memorySchemas({ maxIdLength, maxTextLength }: { maxIdLength: number; maxTextLength: number }) {
  const id = z.string().min(1).max(maxIdLength);
  const text = z.string().min(1).max(maxTextLength);
  const checkpoint = z.object({ through: id, summary: z.string().trim().min(1).max(maxSummaryLength) });
  const batch = z
    .object({
      through: id,
      ids: z.array(id).max(maxBatchTurns).optional(),
      turns: z.array(text).min(1).max(maxBatchTurns),
    })
    .refine(({ ids, turns, through }) => !ids || (ids.length === turns.length && ids.at(-1) === through));
  const memory = z.object({
    checkpoint: checkpoint.optional(),
    pending: z.array(z.object({ id: z.string().max(maxIdLength).optional(), text })).optional(),
    incomplete: z.boolean().optional(),
    batch: batch.optional(),
  });
  return { checkpoint, memory };
}

// Derive the model's choices and the validator from the same visible controls.
/** Validate a proposed screen operation against the visible controls. */
export function screenStep(controls: readonly { id: number; kind: 'input' | 'open' | 'press' | 'manual' }[] = []) {
  const visible = z
    .array(z.object({ id: z.int().nonnegative(), kind: z.enum(['input', 'open', 'press', 'manual']) }))
    .parse(controls);
  if (new Set(visible.map(c => c.id)).size !== visible.length) throw new TypeError('Duplicate control id');
  const inputs = visible.filter(c => c.kind === 'input').map(c => c.id);
  const actions = visible.filter(c => c.kind !== 'input').map(c => c.id);
  return z
    .strictObject({
      message: z.string().min(1).max(1200),
      fields: z
        .array(
          z.strictObject({
            id: inputs.length ? z.literal(inputs) : z.int().nonnegative(),
            value: z.string().max(1500),
          }),
        )
        .max(Math.min(inputs.length, 16))
        .refine(items => new Set(items.map(item => item.id)).size === items.length),
      replyOptions: z.array(z.string().trim().min(1).max(120)).min(2).max(4).optional(),
      clarification: z.enum(['yes_no', 'none']).optional(),
      action: actions.length ? z.literal(actions).nullable() : z.null(),
    })
    .refine(step => step.action === null || !step.fields.length)
    .refine(step => step.clarification !== 'yes_no' || step.replyOptions?.length === 2)
    .refine(step => !step.replyOptions || offeredChoices(step.message, step.replyOptions));
}
