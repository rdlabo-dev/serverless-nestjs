import type { AuthorizedTurn } from './handler.js';
import type { ScopedRead } from '../tools/scoped-reads.js';

// There is no implicit path from private tool services to public model input.
export type TurnContext<C extends object, R extends object, Facts extends object = object> = Omit<
  AuthorizedTurn<R, Facts>,
  'tools' | 'message' | 'budget' | 'context' | 'acknowledgement' | 'permissions'
> & {
  /** A public record kind, never an ID. Loading its evidence isolates broader memory by default. */
  selection?: { kind: string; instructions?: string; load?: (context: C) => Promise<object | undefined> };
  calendar?: import('../tools/calendar.js').CalendarOptions;
  /** Null disables scoped access and defaults to isolated memory. Only explicitly supplied presentation tools remain. */
  context: C | null;
  /** Current server grants for permissioned portable reads. */
  permissions?: readonly string[];
  /** Model-visible routing hints for this request; never private data. */
  facts?: Facts;
  /** Default language for built-in acknowledgements. Unknown locales have no implicit reply. */
  locale?: string;
  /** Localized reply for a standalone thank-you, without generation. */
  acknowledgement?: string;
};

export type HostTurn<C extends object, R extends object, F extends object, S> = TurnContext<C, R, F> &
  Pick<AuthorizedTurn<R, F, S>, 'budget'>;

export type RuntimeTurn = HostTurn<object, object, object, string>;

export type ToolPolicy<C extends object, R extends object> = Pick<
  ScopedRead<C, R>,
  'enabled' | 'instructions' | 'topic' | 'lookup' | 'presentation'
> & { progress?: string; routing?: 'direct' | 'reference' | 'model' };

/** Per-tool authorization and routing hints keyed by tool name; unknown keys fail registration. */
export type ToolPolicies<T, C extends object, R extends object> = {
  [K in keyof T]?: ToolPolicy<C, R> & { scoped?: false };
};
