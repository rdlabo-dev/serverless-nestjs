import type { AuthorizedTurn } from '../request/handler.js';

// There is no implicit path from private tool services to public model input.
export type RequestContext<C extends object, R extends object, Facts extends object = object> = Omit<
  AuthorizedTurn<R, Facts>,
  'tools' | 'message' | 'budget' | 'context' | 'acknowledgement'
> & {
  /** A public record kind, never an ID. Loading its evidence isolates broader memory by default. */
  selection?: { kind: string; instructions?: string; load?: (context: C) => Promise<object | undefined> };
  calendar?: import('../tools/calendar.js').CalendarOptions;
  /** Null disables scoped access and defaults to isolated memory. Only explicitly supplied presentation tools remain. */
  context: C | null;

  /** Model-visible routing hints for this request; never private data. */
  facts?: Facts;
  /** Localized reply for a standalone thank-you, without generation. */
  acknowledgement?: string;
};

export type HostTurn<C extends object, R extends object, F extends object, S> = RequestContext<C, R, F> &
  Pick<AuthorizedTurn<R, F, S>, 'budget'>;

export type RuntimeTurn = HostTurn<object, object, object, string>;
