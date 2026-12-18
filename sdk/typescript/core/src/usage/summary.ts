import type { RunResult, Usage } from '../types/result.js';
import { tokenTotal } from './accounting.js';

type Counts = Pick<Usage, 'inputTokens' | 'outputTokens'>;

/** Server-side reporting only. External calls do not change the turn or settle a budget. */
export function summarizeRun(
  turn: Pick<RunResult, 'trace' | 'usage'>,
  ...external: readonly (Counts | undefined)[]
): Counts & { completedTools: readonly string[]; model: string | null } {
  const names = new Set<string>();
  for (const entry of turn.trace) {
    if (entry.stage === 'tool' && entry.status === 'completed') names.add(entry.name);
  }
  let model: string | null = null;
  for (const call of turn.usage.calls) {
    if (call.stage === 'generate') model = call.model ?? null;
  }
  const counts = [turn.usage, ...external.filter(value => value !== undefined)];
  return {
    completedTools: [...names],
    model,
    inputTokens: tokenTotal(counts, 'inputTokens'),
    outputTokens: tokenTotal(counts, 'outputTokens'),
  };
}
