import { z } from 'zod';

export type OutputContract = ReturnType<typeof outputContract>;

// Per-run only. Never put parsed values or the schema into shared conversation state.
export function outputContract(schema: z.ZodType) {
  if (!(schema instanceof z.ZodType)) throw new TypeError('Expected a Zod output schema');
  const shape = z.toJSONSchema(schema, { io: 'input' });
  let accepted: { text: string; data: unknown } | undefined;
  return {
    instructions:
      'Return the final answer as JSON matching this schema. No Markdown or extra prose. For answer_question put the JSON string in message. ' +
      JSON.stringify(shape),
    async validate(candidate: unknown) {
      accepted = undefined;
      if (typeof candidate !== 'string') return false;
      let value: unknown;
      try {
        value = JSON.parse(candidate);
      } catch {
        return false;
      }
      const parsed = await schema.safeParseAsync(value);
      if (!parsed.success) return false;
      accepted = { text: candidate, data: parsed.data };
      return true;
    },
    result(text: string) {
      return accepted?.text === text ? accepted : undefined;
    },
  };
}
