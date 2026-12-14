import { calendarAnchor } from '../tools/calendar.js';
import type { TurnContext } from './options.js';
import { checkBudget } from '../usage/limits.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkHostAccess, snapshotOptions } from '../agent/admission.js';
import type { z } from 'zod';
import { bindRequestHandler, type RequestAgent, type RequestConnection, type AuthorizedTurn } from './handler.js';
import { prepareReads, type RequestTool, type ReadRegistry } from '../tools/policies.js';

type Awaitable<T> = T | Promise<T>;

export type RequestAgentOptions<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
> = RequestConnection<I, R> &
  ReadRegistry<C, R, T, Fields> & {
    timeZone?: string;
    storage?: never;
    execution?: never;
    /** System guidance for the turn, used when prepare returns no instructions. */
    instructions?: string;
    /** Set the budget here or in `prepare`. Supplying both throws. */
    budget?: AuthorizedTurn<R, Facts, Scope>['budget'];
    /**
     * Read-only renderers offered even without an authorized context. They run outside
     * the shared guard — use only authorized data in their closures.
     */
    presentation?(input: I, context: C | null): Record<string, RequestTool<object, R>> | undefined;
    /**
     * Runs after request validation and rate limiting. Return the authorized turn —
     * message, tool `context`, optional `budget`/`history` — or an immediate `Response`.
     */
    prepare(
      input: I,
    ): Awaitable<Response | (TurnContext<C, R, Facts> & Pick<AuthorizedTurn<R, Facts, Scope>, 'message' | 'budget'>)>;
  };

export function bindRequestAgent<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
>(options: RequestAgentOptions<I, C, R, Facts, Scope, T, Fields>): RequestAgent<I, R, Facts> {
  checkHostAccess(options);
  checkPlanLimits(options);
  for (const key of [
    'storage',
    'execution',
    'threads',
    'memory',
    'ephemeral',
    'calendar',
    'context',
    'output',
    'threadId',
    'signal',
    'interrupts',
    'onUsage',
  ]) {
    if (key in options) throw new TypeError('Unsupported request setting: ' + key);
  }
  const plan = snapshotOptions(options, [
    'onEvent',
    'provider',
    'models',
    'schema',
    'allow',
    'rates',
    'modelInputBytes',
    'maxToolOutputBytes',
    'instructions',
    'budget',
  ]);
  const { prepare, presentation, timeZone } = options;
  const { allow, instructions, budget, ...connection } = plan;
  checkBudget(budget);
  if (typeof options.reply !== 'function' || !options.schema?.safeParse || typeof options.prepare !== 'function')
    throw new TypeError('Supply schema, prepare and reply for a custom request');
  const bind = prepareReads<C, R, T, Fields>(options);
  return bindRequestHandler<I, R, Facts, Scope>({
    ...connection,
    format: ({ message, ...details }) => options.reply(message, details),
    allow: typeof allow === 'function' ? allow.bind(options) : allow,
    async tools(input) {
      const request = await prepare.call(options, input);
      if (request instanceof Response) return request;
      checkHostAccess(request, 'permissions');
      checkPlanLimits(request);
      const { context, facts, permissions, calendar, ...turn } = snapshotOptions(request, [
        'message',
        'context',
        'calendar',
        'facts',
        'permissions',
        'history',
        'isolated',
        'selected',
        'acknowledgement',
        'budget',
        'constraints',
        'instructions',
        'lookup',
        'data',
        'maxLength',
        'maxFields',
        'maxValueLength',
        'descriptions',
        'readInstructions',
      ]);
      checkBudget(turn.budget);
      if (budget !== undefined && turn.budget !== undefined) throw new TypeError('Supply one budget per turn');
      if (context !== null && (!context || typeof context !== 'object'))
        throw new TypeError('Expected an authorized tool context or null');
      const messages = turn.history?.length
        ? turn.history.map(({ role, content }) => ({ role, content }))
        : [{ role: 'user' as const, content: turn.message }];
      const anchor = calendarAnchor(calendar, timeZone);
      const reads = context === null ? [] : await bind(context, messages, permissions, anchor);
      const cards = presentation?.call(options, input, context);
      if (cards) {
        for (const name of Object.keys(cards)) {
          if (Object.hasOwn(options.tools, name)) throw new TypeError('Duplicate presentation tool: ' + name);
        }
        const render = prepareReads({ tools: cards, reply: options.reply });
        for (const card of await render({}, messages, undefined, anchor))
          reads.push({ ...card, presentation: true, read: false });
      }
      return {
        ...turn,
        acknowledgement: turn.acknowledgement ? options.reply(turn.acknowledgement) : undefined,
        context: facts,
        budget: budget ?? turn.budget,
        instructions: turn.instructions ?? instructions,
        tools: reads,
      };
    },
  });
}
