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

export const clarification = z.enum(['yes_no', 'none']);

// Shared by clients validating proposals and servers building screen tools.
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

export function screenStep({ maxLength = 1200, maxFields = 16, maxValueLength = 1500 } = {}) {
  return z.object({
    message: z.string().min(1).max(maxLength),
    fields: z
      .array(z.object({ id: z.number().int().nonnegative(), value: z.string().max(maxValueLength) }))
      .max(maxFields),
    replyOptions: z.array(z.string().trim().min(1).max(120)).min(2).max(4).optional(),
    clarification: clarification.optional(),
    action: z.number().int().nonnegative().nullable(),
  });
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
