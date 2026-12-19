import { unpackTurns } from './history.js';
import type { PackedTurns } from './history.js';

// The host projects authorized facts and identifies roles. Preserve the
// original indices even when UI-only events are omitted from model input.
/** Render dialogue entries for the model. */
export function renderDialogue<T extends object>(
  history: PackedTurns<T>,
  project: (
    text: string,
    context: Omit<T, 'turn'> | undefined,
    turn: number,
  ) => { role: 'user' | 'assistant'; content: string | object } | undefined,
) {
  return unpackTurns(history).flatMap((entry, turn) => {
    const message =
      typeof entry === 'string' ? project(entry, undefined, turn) : project(entry.text, entry.context, turn);
    if (!message) return [];
    const { role, content } = message;
    return { role, content: typeof content === 'string' ? content : JSON.stringify(content) };
  });
}
