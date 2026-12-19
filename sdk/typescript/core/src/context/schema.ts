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

/** Distinguish a yes/no clarification from a reply that needs no confirmation. */
export const clarification = z.enum(['yes_no', 'none']);

// Shared by clients validating proposals and servers building screen tools.
/** Validate a nonnegative integer turn index. */
export const readTurn = z.number().int().nonnegative();

/** One-based selections refer to a previously shown list. The host supplies its grouping fields. */
export function choiceSelections<const F extends z.ZodRawShape>(fields: F, limits: { groups: number; items: number }) {
  if ('numbers' in fields) throw new TypeError('Reserved choice field: numbers');
  for (const limit of [limits.items, limits.groups])
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid choice limit');
  return z
    .array(
      z.strictObject({
        ...fields,
        numbers: z.array(z.number().int().min(1).max(limits.items)).min(1).max(limits.items),
      }),
    )
    .min(1)
    .max(limits.groups);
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
      clarification: clarification.optional(),
      action: actions.length ? z.literal(actions).nullable() : z.null(),
    })
    .refine(step => step.action === null || !step.fields.length)
    .refine(step => step.clarification !== 'yes_no' || step.replyOptions?.length === 2)
    .refine(step => !step.replyOptions || offeredChoices(step.message, step.replyOptions));
}

/** A fresh or amended lookup, a repeat, or a selection from one particular prior reply. */
export function readSelection<const F extends z.ZodRawShape, C extends z.ZodArray>(fields: F, choices: C) {
  if ('readTurn' in fields || 'choiceSelections' in fields) throw new TypeError('Reserved historical selection field');
  return z
    .union([
      z.strictObject({ ...fields, readTurn: readTurn.nullable().prefault(null) }),
      z.strictObject({ readTurn }),
      z
        .strictObject({ readTurn, choiceSelections: choices })
        .describe(
          'Copy the original readTurn and select positions in each offered group. Positions start at 1 in display order.',
        ),
    ])
    .nullable()
    .describe(
      'Repeat an unchanged lookup with only its original readTurn, even after a topic switch. Null selection means the immediately preceding reply only. For changes include the full updated selection and the original readTurn. Use a null readTurn for a new selection.',
    );
}
