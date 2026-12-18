import { Draft } from './abi.js';
import type { decisions } from './decisions.js';
import type { turnGeneration } from './generation.js';
import { repairs } from './repair.js';
import type { Declaration } from '../providers/contract.js';
import type { structuredInference } from './structured-inference.js';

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
  const core = progress.core;
  async function compose<T>(input: unknown[], tool: Declaration, parse: (args: unknown) => T | undefined) {
    core.compose();
    input = withMemory(input);
    const aborted = () => !!signal?.aborted;
    while (core.draft(generation.remaining, aborted()) === Draft.Generate) {
      const correction = progress.repair?.reason;
      const draftInput = correction ? [{ role: 'system', content: repairs[correction] }, ...input] : input;
      const result = await generate({ tools: [tool], required: tool.name, input: draftInput }, progress.generation());
      const calls = result.status === 'calls' ? result.calls : [];
      const call = calls[0];
      const next = core.drafted(
        aborted(),
        result.status === 'unavailable',
        calls.length,
        !!call && !call.invalid && (call.id === undefined || !!call.id.trim()),
      );
      if (next === Draft.Stop) return;
      if (next !== Draft.Parse) continue;
      const answer = parse(call.args);
      if (core.parsed(aborted(), answer !== undefined) !== Draft.Review) continue;
      const accepted = await review({ answer }, draftInput, 'answer');
      if (core.assessed(aborted(), accepted) === Draft.Accept) return answer;
    }
  }

  return {
    compose,
    get started() {
      return !!core.composing();
    },
  };
}
