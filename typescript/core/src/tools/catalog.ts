import type { ScopedRead } from './scoped-reads.js';

export type ToolPolicy<C extends object, R extends object> = Pick<
  ScopedRead<C, R>,
  'enabled' | 'instructions' | 'topic' | 'lookup' | 'presentation'
> & { progress?: string; routing?: 'direct' | 'reference' | 'model' };

type ErrorReply<C, R> =
  | ((error: unknown, context: C) => R | Promise<R>)
  | {
      when: (error: unknown) => boolean;
      report?: (error: unknown, context: C) => void | Promise<void>;
      message: (context: C) => string;
    };

/** Format known failures by screen tool name. Unhandled failures propagate. */
export function formatToolError<C extends object, R extends object>(
  replies: Readonly<Record<string, ErrorReply<C, R>>>,
) {
  const handlers = new Map(Object.entries(replies));
  return async (error: unknown, name: string, context: C): Promise<string | R> => {
    const handle = handlers.get(name);
    if (!handle) throw error;
    if (typeof handle === 'function') return handle(error, context);
    if (handle.when(error) !== true) throw error;
    try {
      await handle.report?.(error, context);
    } catch {
      // Diagnostics must not replace the intended fallback.
    }
    return handle.message(context);
  };
}
