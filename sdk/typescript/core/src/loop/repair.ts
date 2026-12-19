import prompts from './prompts.js';

// The reviewer selects a bounded correction, never a new capability.
export type Repair = 'retry' | 'arguments' | 'lookup' | 'clarify' | 'blocked';
export const repairs: Record<Repair, string> = prompts.repairs;

// A verdict identifies a defect in the current proposal. Generation instructions
// describe the next step and must never double as classification criteria.
export type ReviewKind = 'operation' | 'answer' | 'question' | 'limitation';
export function reviewQuestion(kind: ReviewKind, read = false) {
  const { retry, arguments: args, lookup, clarify, blocked } = prompts.criteria;
  return {
    type: 'choice' as const,
    instructions: read ? prompts.read : prompts.instructions.replace('{kind}', kind),
    criteria: {
      accept: prompts.accepted[kind],
      retry: kind === 'question' ? prompts.questionRetry : retry,
      ...(kind === 'operation' && { arguments: args }),
      lookup,
      ...(kind !== 'question' && { clarify }),
      ...(kind !== 'limitation' && { blocked }),
    },
  };
}
