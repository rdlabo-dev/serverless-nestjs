import { routingFacts } from './facts.js';
import { admitTurn } from './admission.js';
import type { screenStep } from '../context/schema.js';
import { calendarAnchor } from '../tools/calendar.js';
import type { HostTurn } from './options.js';
import { checkBudget } from '../usage/limits.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkHostAccess, snapshotOptions } from '../agent/admission.js';
import type { z } from 'zod';
import { bindRequestHandler, type RequestConnection, type AuthorizedTurn } from './handler.js';
import { prepareReads, type RequestTool, type ReadRegistry } from '../tools/policies.js';
import { bindSource, type ConversationInput, type RequestSource } from './transcript.js';

export type RequestAgentOptions<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, RequestTool<C, R>> = Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape = {},
  Q extends ConversationInput = ConversationInput,
> = RequestConnection<I, R> &
  RequestSource<I, Q, HostTurn<C, R, Facts, Scope>> &
  ReadRegistry<C, R, T, Fields> & {
    timeZone?: string;
    /** Use the step message limit as the default maxLength. Other field limits stay per turn. */
    stepSchema?: ReturnType<typeof screenStep>;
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
    presentation?(input: NoInfer<I>, context: C | null): Record<string, RequestTool<object, R>> | undefined;
  };

// Public inference lives on createAgent. The runtime receives one erased registration.
export function bindRequestAgent(options: RequestAgentOptions<object, object, object>) {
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
    'stepSchema',
    'instructions',
    'budget',
  ]);
  const { presentation, timeZone } = options;
  const { allow, instructions, budget, stepSchema, ...connection } = plan;
  const maxLength = stepSchema?.shape.message.maxLength ?? undefined;
  checkBudget(budget);
  if (typeof options.reply !== 'function' || !options.schema?.safeParse || typeof options.prepare !== 'function')
    throw new TypeError('Supply schema, prepare and reply for a custom request');
  const prepare = bindSource(options);
  const bind = prepareReads(options);
  return bindRequestHandler<object, object>({
    ...connection,
    format: ({ message, ...details }) => options.reply(message, details),
    allow: typeof allow === 'function' ? allow.bind(options) : allow,
    async tools(input) {
      const prepared = await prepare(input);
      if (prepared instanceof Response) return prepared;
      const admitted = await admitTurn(prepared, budget);
      if (admitted instanceof Response) return admitted;
      const { turn, context, permissions, calendar, facts, selectedRecord } = admitted;
      const messages = turn.history?.length
        ? turn.history.map(({ role, content }) => ({ role, content }))
        : [{ role: 'user' as const, content: turn.message }];
      const anchor = calendarAnchor(calendar, timeZone);
      if (calendar || timeZone !== undefined) {
        turn.sharedData = { today: anchor.today, timeZone: anchor.timeZone, ...turn.sharedData };
      }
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
        context: routingFacts(reads, facts, selectedRecord),
        maxLength: turn.maxLength ?? maxLength,
        instructions: turn.instructions ?? instructions,
        tools: reads,
      };
    },
  });
}
