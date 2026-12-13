import type { decisions } from './decisions.js';
import type { turnGeneration } from './generation.js';
import { repairs } from './repair.js';
import type { Declaration, structuredInference } from './structured-inference.js';
import { runTurn } from './turn.js';

// Drafts share the current turn's review and generation limits. Once
// composition starts, control must not return to the original read.
export function draftComposer(options: {
  generation: ReturnType<typeof turnGeneration>;
  generate: ReturnType<ReturnType<typeof structuredInference>['generator']>;
  progress: ReturnType<typeof decisions>['progress'];
  review: ReturnType<typeof decisions>['review'];
  withMemory(input: unknown[]): unknown[];
  signal?: AbortSignal;
}) {
  const { generation, generate, progress, review, withMemory, signal } = options;
  let drafted = false;
  async function compose<T>(input: unknown[], tool: Declaration, parse: (args: unknown) => T | undefined) {
    drafted = true;
    input = withMemory(input);
    if (!progress.canGenerate(generation.remaining)) return;
    // Use the same turn driver with no executable tools. A draft can
    // consume the remaining steps, but can never re-enter the read.
    let reviewedInput = input;
    return runTurn<unknown, T | undefined, { tools: [] }>({
      maxSteps: generation.remaining,
      signal,
      query: () => ({ tools: [] }),
      context: () => undefined,
      usage: () => {},
      async infer() {
        if (!progress.canGenerate(generation.remaining)) return { status: 'unavailable', tokens: 0 };

        const correction = progress.repair?.reason;
        const draftInput =
          correction && correction !== 'retry' ? [{ role: 'system', content: repairs[correction] }, ...input] : input;
        reviewedInput = draftInput;
        const result = await generate({ tools: [tool], required: tool.name, input: draftInput }, progress.generation());
        if (result.status === 'unavailable') return result;
        const call = result.calls.length === 1 ? result.calls[0] : undefined;
        const answer =
          call && !call.invalid && (call.id === undefined || call.id.trim()) ? parse(call.args) : undefined;
        return answer === undefined
          ? { status: 'calls', calls: [], tokens: result.tokens }
          : { status: 'answer', answer, tokens: result.tokens };
      },
      review: (proposal) => review(proposal, reviewedInput),
      answer: (value) => value as T,
      unavailable: () => undefined,
      exhausted: () => undefined,
    });
  }

  return {
    compose,
    get started() {
      return drafted;
    },
  };
}
