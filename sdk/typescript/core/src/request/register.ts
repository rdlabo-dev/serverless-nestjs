import { screenReply, type Step } from '../tools/controls.js';
import { routingFacts } from './facts.js';
import { admitTurn } from './admission.js';
import { calendarAnchor } from '../tools/calendar.js';
import type { HostTurn } from './options.js';
import { checkBudget } from '../usage/limits.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkDelivery } from '../transport/delivery.js';
import { checkHostAccess, checkNoRequest, snapshotOptions } from '../agent/admission.js';
import type { GuardFields } from '../tools/guard.js';
import { bindRequestHandler, type RequestAgent, type RequestConnection, type AuthorizedTurn } from './handler.js';
import type { ChatRead } from '../tools/rendering.js';
import { prepareReads, type ReadRegistry } from './policies.js';
import { bindSource, type ConversationInput, type RequestSource } from './transcript.js';
import { immediate } from './immediate.js';

export type RequestAgentOptions<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, ChatRead<C, R>> = Record<string, ChatRead<C, R>>,
  Fields extends GuardFields = Record<never, never>,
  Q extends ConversationInput = ConversationInput,
> = Pick<ReadRegistry<C, R, T, Fields>, 'tools'> &
  RequestConnection<I, R> &
  Screen<I, C, R, Facts, Scope, T, Fields> &
  RequestSource<I, Q, HostTurn<C, R, Facts, Scope>, NoInfer<R>>;

type Screen<
  I extends object,
  C extends object,
  R extends object,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, ChatRead<C, R>> = Record<string, ChatRead<C, R>>,
  Fields extends GuardFields = Record<never, never>,
> = Omit<ReadRegistry<C, R, T, Fields>, 'reply' | 'tools'> &
  (Step extends R
    ? { reply?: ReadRegistry<C, R, T, Fields>['reply'] }
    : Pick<ReadRegistry<C, R, T, Fields>, 'reply'>) & {
    timeZone?: string;
    /** Use the step message limit as the default maxLength. Other field limits stay per turn. */
    stepSchema?: { shape: { message: { maxLength: number | null } } };
    storage?: never;
    execution?: never;
    /** System guidance for the turn, used when prepare returns no instructions. */
    instructions?: string;
    /** Shorter instructions for direct reads when no record is selected. */
    readInstructions?: string;
    /** Set the budget here or in `prepare`. Supplying both throws. */
    budget?: AuthorizedTurn<R, Facts, Scope>['budget'];
    /**
     * Read-only renderers offered even without an authorized context. They run outside
     * the shared guard — use only authorized data in their closures.
     */
    presentation?(input: NoInfer<I>, context: C | null): Record<string, ChatRead<object, R>> | undefined;
  };

// Contextually type prepare(input, question) even when the transcript arrives via an object spread.
export function createAgentHandler<
  I extends object,
  C extends object,
  R extends object = Step,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, ChatRead<C, R>> = Record<string, ChatRead<C, R>>,
  Fields extends GuardFields = Record<never, never>,
  Q extends ConversationInput = ConversationInput,
>(
  options: Extract<RequestAgentOptions<I, C, R, Facts, Scope, T, Fields, Q>, { transcript: object }>,
): RequestAgent<I, R, Facts, C>;
export function createAgentHandler<
  I extends object,
  C extends object,
  R extends object = Step,
  Facts extends object = object,
  Scope = string,
  T extends Record<string, ChatRead<C, R>> = Record<string, ChatRead<C, R>>,
  Fields extends GuardFields = Record<never, never>,
  Q extends ConversationInput = ConversationInput,
>(options: RequestAgentOptions<I, C, R, Facts, Scope, T, Fields, Q>): RequestAgent<I, R, Facts, C>;
export function createAgentHandler(options: object) {
  return bindRequestAgent(options as RequestAgentOptions<object, object, object>);
}

function bindRequestAgent(
  options: RequestAgentOptions<object, object, object>,
  registration?: Pick<RequestAgentOptions<object, object, object>, 'tools' | 'provider' | 'models'>,
) {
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
    'readInstructions',
    'budget',
  ]);
  if (registration) Object.assign(plan, registration);
  const { presentation, timeZone } = options;
  const { allow, instructions, readInstructions, budget, stepSchema, ...connection } = plan;
  const maxLength = stepSchema?.shape.message.maxLength ?? undefined;
  checkBudget(budget);
  const { reply: customReply, policies, guard, onToolError } = options;
  const { tools } = registration ?? options;
  const reply = customReply === undefined ? screenReply : customReply.bind(options);
  if (typeof reply !== 'function' || !options.schema?.safeParse || typeof options.prepare !== 'function')
    throw new TypeError('Supply schema, prepare and an optional reply function for a custom request');
  const prepare = bindSource(options);
  const bind = prepareReads({ tools, policies, guard, onToolError, reply });
  return bindRequestHandler<object, object>({
    ...connection,
    format: ({ message, ...details }) => reply(message, details),
    allow: typeof allow === 'function' ? allow.bind(options) : allow,
    async tools(input, host) {
      const prepared = await prepare(input, host);
      if (prepared instanceof Response || immediate in prepared) return prepared;
      const admitted = await admitTurn(prepared, budget);
      if (admitted instanceof Response) return admitted;
      const { turn, context, permissions, calendar, facts, selectedRecord } = admitted;
      const anchor = calendarAnchor(calendar, timeZone);
      if (calendar || timeZone !== undefined) {
        turn.sharedData = { today: anchor.today, timeZone: anchor.timeZone, ...turn.sharedData };
      }
      const reads = context === null ? [] : await bind(context, permissions, anchor);
      const cards = presentation?.call(options, input, context);
      if (cards) {
        for (const name of Object.keys(cards)) {
          if (Object.hasOwn(tools, name)) throw new TypeError('Duplicate presentation tool: ' + name);
        }
        const render = prepareReads({ tools: cards, reply });
        for (const card of await render({}, undefined, anchor))
          reads.push({ ...card, presentation: true, read: false });
      }
      return {
        ...turn,
        acknowledgement: turn.acknowledgement ? reply(turn.acknowledgement) : undefined,
        context: routingFacts(reads, facts, selectedRecord),
        maxLength: turn.maxLength ?? maxLength,
        instructions: admitted.selectionInstructions
          ? [turn.instructions ?? instructions, admitted.selectionInstructions].filter(Boolean).join('\n')
          : (turn.instructions ?? instructions),
        readInstructions: turn.readInstructions ?? (turn.selected ? undefined : readInstructions),
        tools: reads,
      };
    },
  });
}

type Preset = import('../agent/structured.js').StructuredPreset;
type Connection = import('../agent/structured.js').StructuredProvider | undefined;
type Registration<
  I extends object,
  C extends object,
  R extends object,
  F extends object,
  S,
  T extends Record<string, ChatRead<C, R>>,
  Fields extends GuardFields,
  M extends Connection,
  Source,
> = Pick<ReadRegistry<C, R, T, Fields>, 'tools'> & {
  model: M;
  request: Omit<RequestConnection<I, R>, 'provider' | 'models' | 'schema'> & {
    schema: { safeParse(value: unknown): { success: false } | { success: true; data: I } };
  } & Screen<I, C, R, F, S, T, Fields> &
    Source;
} & ([M] extends [Preset | undefined] ? { models?: Partial<Preset['models']> } : { models: Preset['models'] });

export interface RequestFactory {
  // Contextually type prepare(input, question) even when the transcript arrives via an object spread.
  <
    M extends Connection,
    I extends object,
    C extends object,
    R extends object = Step,
    Facts extends object = object,
    Scope = string,
    T extends Record<string, ChatRead<C, R>> = Record<string, ChatRead<C, R>>,
    Fields extends GuardFields = Record<never, never>,
    Q extends ConversationInput = ConversationInput,
  >(
    options: Registration<
      I,
      C,
      R,
      Facts,
      Scope,
      T,
      Fields,
      M,
      Extract<RequestSource<I, Q, HostTurn<C, R, Facts, Scope>, NoInfer<R>>, { transcript: object }>
    >,
  ): RequestAgent<I, R, Facts, C>;
  <
    M extends Connection,
    I extends object,
    C extends object,
    R extends object = Step,
    Facts extends object = object,
    Scope = string,
    T extends Record<string, ChatRead<C, R>> = Record<string, ChatRead<C, R>>,
    Fields extends GuardFields = Record<never, never>,
    Q extends ConversationInput = ConversationInput,
  >(
    options: Registration<
      I,
      C,
      R,
      Facts,
      Scope,
      T,
      Fields,
      M,
      Extract<RequestSource<I, Q, HostTurn<C, R, Facts, Scope>, NoInfer<R>>, { transcript?: never }>
    >,
  ): RequestAgent<I, R, Facts, C>;
}

export function registerRequest(input: object) {
  checkDelivery(input);
  checkNoRequest(input as Parameters<typeof checkNoRequest>[0]);
  const { model, models, tools, request, ...rest } = snapshotOptions(
    input as { model: object; models?: object; tools: object; request: object },
    ['model', 'models', 'tools', 'request'],
  );
  if (Object.keys(rest).length) throw new TypeError('Unsupported request agent setting: ' + Object.keys(rest)[0]);
  for (const key of ['provider', 'tools', 'model', 'models'])
    if (key in request) throw new TypeError('Unsupported request setting: ' + key);
  // Preserve the host instance as the receiver of admission and screen callbacks.
  return bindRequestAgent(
    request as RequestAgentOptions<object, object, object>,
    { provider: model, models, tools } as Parameters<typeof bindRequestAgent>[1],
  );
}
