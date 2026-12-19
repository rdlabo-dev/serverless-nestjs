import { threadSnapshot } from './snapshot.js';
import { snapshot } from './conversation.js';
import type { Checkpoint } from './compaction.js';
import type { ThreadStore } from '../conversation/thread-store.js';

/** Request-local adapter for one authorized, chronological host transcript. The host persists the new pair. */
export function messageHistory(
  rows: readonly { id: string; role: 'user' | 'assistant'; content: string }[],
  previous?: Checkpoint,
) {
  const messages: string[] = [];
  const ids: string[] = [];
  let user: string | undefined;
  for (const row of rows) {
    if (row.role === 'user') user = row.content;
    else if (row.role === 'assistant' && user !== undefined) {
      messages.push(user, row.content);
      ids.push(row.id);
      user = undefined;
    }
  }
  if (new Set(ids).size !== ids.length) throw new TypeError('Duplicate reply id');
  const index = previous ? ids.indexOf(previous.through) : -1;
  const checkpoint = previous && index >= 0 ? { ...previous, through: String(index * 2 + 1) } : undefined;
  let accepted: Checkpoint | undefined;
  let owner: string | undefined;
  const conversations: ThreadStore = {
    async load(key) {
      if (owner !== undefined) throw new Error('Create a new message history for each run');
      owner = key;
      return threadSnapshot.encode(snapshot({ messages }, checkpoint));
    },
    async save(key, state) {
      if (owner !== key) throw new Error('Unexpected conversation');
      const next = threadSnapshot.decode(state).checkpoint;
      if (!next) return;
      const through = ids[(Number(next.through) - 1) / 2];
      if (through && through !== previous?.through) accepted = { ...next, through };
    },
  };
  return {
    threadId: crypto.randomUUID(),
    conversations,
    /** Return the newly accepted checkpoint with its original reply ID, if one was saved. */
    checkpoint: () => accepted,
  };
}
