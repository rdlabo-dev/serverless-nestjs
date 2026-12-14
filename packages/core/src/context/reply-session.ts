export interface ReplyClaim {
  readonly question: string;
  readonly id: string;
}

/**
 * One local writer per open transcript. The host's atomic claim arbitrates
 * between devices. Discard the session when changing the authorized scope.
 */
export function createReplySession(onActive: (claim: ReplyClaim | undefined) => void) {
  let pending = false;
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      onActive(undefined);
    },
    async run(
      claim: ReplyClaim,
      work: {
        acquire(): Promise<boolean>;
        /** Return false only when no answer was saved or queued for retry. */
        answer(): Promise<boolean>;
        release(): Promise<void>;
      },
    ): Promise<boolean> {
      if (closed || pending) return false;
      if (!claim.id || !claim.question || claim.id === claim.question) throw new TypeError('Invalid reply claim');
      const pair = Object.freeze({ question: claim.question, id: claim.id });
      pending = true;
      try {
        if (!(await work.acquire()) || closed) return false;
        try {
          onActive(pair);
          if (closed) return false;
          const completed = await work.answer();
          if (!completed && !closed) await work.release();
          return completed && !closed;
        } finally {
          if (!closed) onActive(undefined);
        }
      } finally {
        pending = false;
      }
    },
  };
}
