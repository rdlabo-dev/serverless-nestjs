import type { AuthorizedTurn } from './handler.js';
import type { ScopedRead } from '../tools/scoped-reads.js';

// There is no implicit path from private tool services to public model input.
export type TurnContext<C extends object, R extends object, Facts extends object = object> = Omit<
  AuthorizedTurn<R, Facts>,
  'tools' | 'message' | 'budget' | 'context' | 'acknowledgement' | 'permissions'
> & {
  calendar?: import('../tools/calendar.js').CalendarOptions;
  /** Null disables scoped access. Only explicitly supplied presentation tools remain. */
  context: C | null;
  /** Current server grants for permissioned portable reads. */
  permissions?: readonly string[];
  /** Model-visible routing hints for this request; never private data. */
  facts?: Facts;
  /** Localized reply for a standalone thank-you, without generation. */
  acknowledgement?: string;
};

export type ToolPolicy<C extends object, R extends object> = Pick<
  ScopedRead<C, R>,
  'enabled' | 'instructions' | 'read' | 'topic' | 'lookup' | 'presentation'
> & { progress?: string };

/** Per-tool authorization and routing hints keyed by tool name; unknown keys fail registration. */
export type ToolPolicies<T, C extends object, R extends object> = {
  [K in keyof T]?: ToolPolicy<C, R> & { scoped?: false };
};
