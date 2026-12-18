import type { AnswerStep } from '../types/structured-plan.js';

/** How to turn gathered facts into a reviewed draft reply. */
interface Draft<R> {
  /** What the draft must state, in model-facing language. */
  instructions: string;
  /** Include the latest user message in the draft input. @default true */
  includeQuestion?: boolean;
  /** Reply used when the draft produces no message or the formatter declines. */
  fallback?: R;
  /** Map an accepted draft to the app's reply type; `undefined` selects `fallback`. */
  format?(message: string): R | undefined;
}

// Only values created by application code trigger another model step.
// Neither the source data nor the callbacks are part of the wire reply.
export class Evidence<R> {
  #facts: object;
  #draft: Draft<R>;
  constructor(facts: object, draft: Draft<R>) {
    this.#facts = facts;
    this.#draft = draft;
  }
  // Never serialize a draft as a successful empty object, even inside another result.
  toJSON(): never {
    throw new TypeError('Evidence requires a reviewed draft. Return public data from shared tools.');
  }
  async resolve(answer: AnswerStep['answer']) {
    const { instructions, includeQuestion, format, fallback } = this.#draft;
    const message = await answer(instructions, this.#facts, { includeQuestion });
    if (!message) return fallback;
    return format ? (format(message) ?? fallback) : { message };
  }
}

/**
 * Return this from a read tool to draft the reply from `facts` in a separate
 * reviewed step. The model receives the facts, instructions and dialogue.
 * Keep private data in the formatter closure or fallback reply.
 */
export function fromEvidence<R extends object>(facts: object, draft: Draft<R>) {
  return new Evidence(facts, draft);
}
