import type { AuthorizedTurn } from '../request/handler.js';
import type { NoOrchestration } from '../agent/admission.js';

export type RequestContext<C extends object, Scope = string> = Omit<
  AuthorizedTurn<object, Scope>,
  'tools' | 'message'
> &
  NoOrchestration & {
    calendar?: import('../tools/calendar.js').CalendarOptions;
    /** Private services. Null disables all application reads. */
    context: C | null;
  };

export type RuntimeTurn = RequestContext<object>;
