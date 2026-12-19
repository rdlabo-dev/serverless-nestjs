import { hasCheckpointBoundary, type TranscriptRow } from './transcript.js';

interface Page<Row> {
  /** Newest first. An unreadable item marks a gap, never filter it out. */
  items: readonly (Row | undefined)[];
  nextCursor?: string | null;
}

/** One authorized history window. Replace it when the head or scope changes. */
export function createTranscriptArchive<Row extends TranscriptRow>(nextCursor?: string | null, incomplete = false) {
  let cursor = incomplete ? undefined : nextCursor;
  let failed = false;
  let older: Row[] = [];
  const seen = new Set<string>();
  return {
    /** Coverage of the authorized window. A failed page is retryable on the next extend. */
    status(): 'complete' | 'pending' | 'incomplete' {
      return incomplete || failed ? 'incomplete' : cursor ? 'pending' : 'complete';
    },
    /** True only when the last page request failed and its cursor is still available. */
    retryable(): boolean {
      return failed && !!cursor;
    },
    /** Fetch at most two pages per turn. Failed loads leave the cursor retryable. */
    async extend(load: (before: string) => Promise<Page<Row>>) {
      for (let pages = 0; pages < 2 && cursor; pages++) {
        const before: string = cursor;
        let page: Page<Row>;
        try {
          page = await load(before);
        } catch (error) {
          if (cursor === before) failed = true;
          throw error;
        }
        if (cursor !== before) return;
        failed = false;
        seen.add(before);
        const batch: Row[] = [];
        for (const row of page.items) {
          if (!row) {
            incomplete = true;
            break;
          }
          batch.push(row);
        }
        older = batch.reverse().concat(older);
        if (page.nextCursor && seen.has(page.nextCursor)) incomplete = true;
        cursor = incomplete ? undefined : page.nextCursor;
      }
    },
    /** Prepend loaded pages to the current rows and drop leading replies without a parent reference. */
    history(head: readonly Row[]) {
      const rows = older.concat(head);
      // An explicit orphan is evidence of a gap for openTranscript.
      const first = rows.findIndex(row => row.speaker === 'user' || row.replyTo !== undefined);
      return first < 0 ? [] : rows.slice(first);
    },
    /** Check for uninterrupted coverage back to the checkpoint or the start of history. */
    canCompact(rows: readonly Row[]) {
      return !incomplete && !failed && (!cursor || hasCheckpointBoundary(rows));
    },
  };
}
