import { checkBoundTool } from './contract.js';
import type { ScopedRead } from './scoped-reads.js';
import type { GuardFields, GuardValues, ReadGuard } from './guard.js';
import { DraftRead, FormattedRead, type ChatRead } from './rendering.js';
import { guardReads, portableRead, type GuardedReads, type PortableRead } from './registry.js';

export type ToolPolicy<C extends object, R extends object> = Pick<
  ScopedRead<C, R>,
  'enabled' | 'instructions' | 'topic' | 'lookup' | 'presentation'
> & { progress?: string; routing?: 'direct' | 'reference' | 'model' };

type Registration<C extends object, R extends object> = ToolPolicy<C, R> &
  ({ shared: true; enabled?: never } | { shared?: false }) & {
    tool: ChatRead<C, R>;
    guard?: { fields: GuardFields };
    onError?:
      | ((error: unknown, context: C) => R | Promise<R>)
      | {
          when: (error: unknown) => boolean;
          report?: (error: unknown, context: C) => void | Promise<void>;
          message: (context: C) => string;
        };
    permissions?: never;
    approve?: never;
    needsApproval?: never;
  };

type Source<T> = T extends { tool: infer Op }
  ? Op extends { readonly source: infer Original extends PortableRead<never, unknown> }
    ? Original
    : Op
  : never;
type GuardOf<T> = T extends unknown ? ('guard' extends keyof T ? NonNullable<T['guard']> : never) : never;
type GuardContext<G> =
  NonNullable<G> extends { check: (input: never, context: infer C extends object) => unknown } ? C : never;
type Shared<T> = {
  [K in keyof T as T[K] extends { shared: true } ? K : never]: [GuardOf<T[K]>] extends [never]
    ? Source<T[K]>
    : GuardedReads<{ read: Source<T[K]> }, GuardContext<GuardOf<T[K]>>>['read'];
};

// Infer each guard's fields independently, including catalogs with unguarded reads.
type Guards<C extends object, R extends object, F> = {
  [K in keyof F]: Registration<C, R> & {
    guard?: {
      fields: F[K];
      check: (
        fields: GuardValues<Extract<F[K], GuardFields>>,
        context: C,
      ) => string | undefined | Promise<string | undefined>;
    };
  };
};

export interface ReadCatalog<C extends object, R extends object, Names extends PropertyKey, SharedTools> {
  chat: {
    tools: Readonly<Record<Names, ChatRead<C, R>>>;
    policies: Record<string, ToolPolicy<C, R>>;
    onToolError(error: unknown, name: string, context: C): Promise<string | R>;
  };
  shared: SharedTools;
}

export interface RegisterReads<C extends object, R extends object> extends ReturnType<typeof readFactory<C, R>> {}

/** Declare each operation once. Only explicit shared entries leave the chat catalog. */
export function defineReads<C extends object, R extends object>(): RegisterReads<C, R> {
  return readFactory<C, R>();
}

function readFactory<C extends object, R extends object>() {
  return function <const T extends Record<string, Registration<C, R>>, F>(entries: T & Guards<C, R, F>): ReadCatalog<C, R, keyof T, Shared<T>> {
    const tools: Record<string, ChatRead<C, R>> = Object.create(null);
    const policies: Record<string, ToolPolicy<C, R>> = Object.create(null);
    const shared: Record<string, PortableRead<C, unknown>> = Object.create(null);
    const errors = new Map<string, NonNullable<Registration<C, R>['onError']>>();
    for (const [name, entry] of Object.entries(
      entries as Record<string, Registration<C, R> & { guard?: ReadGuard<C, GuardFields> }>,
    )) {
      checkBoundTool(entry);
      if (entry.shared !== undefined && typeof entry.shared !== 'boolean')
        throw new TypeError('Expected a boolean for shared: ' + name);
      if (entry.shared && entry.enabled) throw new TypeError('Use tool permissions for shared reads: ' + name);
      const { tool, guard, shared: expose, onError, ...policy } = entry;
      const checked = <Value>(source: PortableRead<C, Value>): PortableRead<C, Value | string> => {
        if (!guard && !portableRead(name, source)) throw new TypeError('Expected a portable read: ' + name);
        const read = guard ? guardReads(guard, { [name]: source })[name]! : source;
        if (expose === true) shared[name] = read;
        return read;
      };
      if (tool instanceof DraftRead)
        tools[name] = new DraftRead<C>(checked(tool.source), tool.instructions, tool.includeQuestion);
      else if (tool instanceof FormattedRead) tools[name] = new FormattedRead(checked(tool.source), tool.format);
      else tools[name] = checked(tool);
      policies[name] = policy;
      if (onError) errors.set(name, onError);
    }
    async function onToolError(error: unknown, name: string, context: C) {
      const handle = errors.get(name);
      if (!handle) throw error;
      if (typeof handle === 'function') return handle(error, context);
      if (handle.when(error) !== true) throw error;
      try {
        await handle.report?.(error, context);
      } catch {
        /* Diagnostics must not replace the intended fallback. */
      }
      return handle.message(context);
    }
    return {
      chat: { tools: tools as { [K in keyof T]: ChatRead<C, R> }, policies, onToolError },
      shared: shared as Shared<T>,
    };
  };
}
