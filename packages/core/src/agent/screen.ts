import { checkBudget } from '../usage/limits.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkHostAccess, snapshotOptions } from './admission.js';
import type { z } from 'zod';
import {
  createScreenHandler,
  type ScreenHandler,
  type ScreenConnection,
  type ScreenTurn,
} from '../screen/assistant.js';
import { prepareScreenTools, type ServerTool, type ScreenTool, type ScreenRegistry } from '../tools/policies.js';

type Awaitable<T> = T | Promise<T>;

// There is no implicit path from private tool services to public model input.
export type AppScreen<C extends object, R extends object, Facts extends object = object> = Omit<
  ScreenTurn<R, Facts>,
  'tools' | 'message' | 'budget' | 'context' | 'acknowledgement' | 'permissions'
> & {
  /** Null disables scoped access. Only explicitly supplied presentation tools remain. */
  context: C | null;
  /** Current server grants for permissioned portable reads. */
  permissions?: readonly string[];
  /** Model-visible routing hints for this request; never private data. */
  facts?: Facts;
  /** Localized reply for a standalone thank-you, without generation. */
  acknowledgement?: string;
};

export type ScreenAgentOptions<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, ScreenTool<C, R>> = Record<string, ScreenTool<C, R>>,
  Fields extends z.ZodRawShape = {},
> = ScreenConnection<I, R> &
  ScreenRegistry<C, R, T, Fields> & {
    /** System guidance for the turn, used when `prepare` returns no `instructions`. */
    instructions?: string;
    /** Set the budget here or in `prepare`. Supplying both throws. */
    budget?: ScreenTurn<R, Facts, Scope>['budget'];
    /**
     * Read-only renderers offered even without an authorized context. They run outside
     * the shared guard — use only authorized data in their closures.
     */
    presentation?(input: I, context: C | null): Record<string, ServerTool<R>> | undefined;
    /**
     * Runs after request validation and rate limiting. Return the authorized turn —
     * message, tool `context`, optional `budget`/`history` — or an immediate `Response`.
     */
    prepare(
      input: I,
    ): Awaitable<Response | (AppScreen<C, R, Facts> & Pick<ScreenTurn<R, Facts, Scope>, 'message' | 'budget'>)>;
  };

export function createScreenAgent<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, ScreenTool<C, R>> = Record<string, ScreenTool<C, R>>,
  Fields extends z.ZodRawShape = {},
>(options: ScreenAgentOptions<I, C, R, Facts, Scope, T, Fields>): ScreenHandler<I, R, Facts> {
  checkHostAccess(options);
  checkPlanLimits(options);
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
  const { prepare, presentation } = options;
  const { allow, instructions, budget, ...connection } = plan;
  checkBudget(budget);
  const bind = prepareScreenTools<C, R, T, Fields>(options);
  return createScreenHandler<I, R, Facts, Scope>({
    ...connection,
    allow: typeof allow === 'function' ? allow.bind(options) : allow,
    async tools(input) {
      const request = await prepare.call(options, input);
      if (request instanceof Response) return request;
      checkHostAccess(request, 'permissions');
      checkPlanLimits(request);
      const { context, facts, permissions, ...turn } = snapshotOptions(request, [
        'message',
        'context',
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
      const reads = context === null ? [] : await bind(context, messages, permissions);
      const cards = presentation?.call(options, input, context);
      if (cards) {
        for (const name of Object.keys(cards)) {
          if (Object.hasOwn(options.tools, name)) throw new TypeError('Duplicate presentation tool: ' + name);
        }
        const render = prepareScreenTools({ tools: cards, reply: options.reply });
        for (const card of await render({}, messages)) reads.push({ ...card, presentation: true, read: false });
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
