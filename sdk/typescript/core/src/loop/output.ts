import { inputShape, type ModelSchema } from '../schema.js';
import { validateInput } from '../utils/validate.js';

export type OutputContract = ReturnType<typeof outputContract>;

// Per-run only. Never put parsed values or the schema into shared conversation state.
export function outputContract(schema: ModelSchema) {
  const shape = inputShape(schema);
  let accepted: { text: string; data: unknown } | undefined;
  return {
    instructions:
      'Return the final answer as JSON matching this schema. No Markdown or extra prose. For answer_question, ask_user and explain_blocker put the JSON string in message. ' +
      shape,
    async validate(candidate: unknown) {
      accepted = undefined;
      if (typeof candidate !== 'string') return false;
      let value: unknown;
      try {
        value = JSON.parse(candidate);
      } catch {
        return false;
      }
      const parsed = await validateInput(schema, value);
      if (parsed.issues) return false;
      accepted = { text: candidate, data: parsed.value };
      return true;
    },
    result(text: string) {
      return accepted?.text === text ? accepted : undefined;
    },
  };
}
