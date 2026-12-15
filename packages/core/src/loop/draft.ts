import type { decisions } from './decisions.js';
import type { turnGeneration } from './generation.js';
import { repairs } from './repair.js';
import type { Declaration, structuredInference } from './structured-inference.js';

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
    while (!signal?.aborted && progress.canGenerate(generation.remaining)) {
      const correction = progress.repair?.reason;
      const draftInput =
        correction && correction !== 'retry' ? [{ role: 'system', content: repairs[correction] }, ...input] : input;
      const result = await generate({ tools: [tool], required: tool.name, input: draftInput }, progress.generation());
      if (signal?.aborted || result.status === 'unavailable') return;
      const call = result.calls.length === 1 ? result.calls[0] : undefined;
      if (!call || call.invalid || (call.id !== undefined && !call.id.trim())) continue;

      const answer = parse(call.args);
      if (signal?.aborted) return;
      if (answer !== undefined && (await review({ answer }, draftInput))) return signal?.aborted ? undefined : answer;
    }
  }

  return {
    compose,
    get started() {
      return drafted;
    },
  };
}
