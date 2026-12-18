import { screenReply, type Step } from '../tools/controls.js';
import { routingFacts } from './facts.js';
import { admitTurn } from './admission.js';
import { calendarAnchor } from '../tools/calendar.js';
import type { HostTurn } from '../types/request.js';
import { checkBudget } from '../usage/limits.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkDelivery } from '../transport/delivery.js';
import { retiredSettings, checkHostAccess, checkNoRequest, snapshotOptions } from '../agent/admission.js';
import {
  bindRequestHandler,
  type RequestAgent,
  type RequestConnection,
  type RequestModel,
  type AuthorizedTurn,
} from './handler.js';
import { prepareReads, type ReadRegistry } from './reads.js';
import { bindSource, type ConversationInput, type RequestSource } from './transcript.js';
import { immediate } from './immediate.js';

type Screen<C extends object, R extends object, Facts extends object = object, Scope = string> = (Step extends R
  ? { reply?: ReadRegistry<C, R>['reply'] }
  : Pick<ReadRegistry<C, R>, 'reply'>) & {
  timeZone?: string;
  /** Use the step message limit as the default maxLength. Other field limits stay per turn. */
  stepSchema?: { shape: { message: { maxLength: number | null } } };
  storage?: never;
  execution?: never;
  /** System guidance for the turn, used when prepare returns no instructions. */
  instructions?: string;
  /** Set the budget here or in `prepare`. Supplying both throws. */
  budget?: AuthorizedTurn<R, Facts, Scope>['budget'];
};

type RequestSettings = Omit<RequestConnection<object, object>, 'provider' | 'models'> &
  Screen<object, object, object> &
  RequestSource<object, ConversationInput, HostTurn<object, object, object, string>, object>;

export function registerRequest(input: object) {
  checkDelivery(input);
  checkNoRequest(input as Parameters<typeof checkNoRequest>[0]);
  const {
    model,
    models,
    tools,
    request: options,
    ...rest
  } = snapshotOptions(
    input as {
      model: Connection;
      models?: Partial<Preset['models']>;
      tools: ReadRegistry<object, object>['tools'];
      request: RequestSettings;
    },
    ['model', 'models', 'tools', 'request'],
  );
  if (Object.keys(rest).length) throw new TypeError('Unsupported request agent setting: ' + Object.keys(rest)[0]);

  checkHostAccess(options);
  checkPlanLimits(options);
  for (const key of [
    ...retiredSettings,
    'provider',
    'tools',
    'model',
    'models',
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
    'schema',
    'allow',
    'rates',
    'modelInputBytes',
    'maxToolOutputBytes',
    'stepSchema',
    'instructions',
    'budget',
  ]);
  const { timeZone } = options;
  const { allow, instructions, budget, stepSchema, ...connection } = plan;
  const maxLength = stepSchema?.shape.message.maxLength ?? undefined;
  checkBudget(budget);
  const { reply: customReply } = options;
  const reply = customReply === undefined ? screenReply : customReply.bind(options);
  if (typeof reply !== 'function' || !options.schema?.safeParse || typeof options.prepare !== 'function')
    throw new TypeError('Supply schema, prepare and an optional reply function for a custom request');
  const prepare = bindSource(options);
  const bind = prepareReads({ tools, reply });
  return bindRequestHandler<object, object>({
    ...connection,
    ...({ provider: model, models } as RequestModel),
    format: ({ message, ...details }) => reply(message, details),
    allow: typeof allow === 'function' ? allow.bind(options) : allow,
    async tools(input, host) {
      const prepared = await prepare(input, host);
      if (prepared instanceof Response || immediate in prepared) return prepared;
      const admitted = await admitTurn(prepared, budget);
      if (admitted instanceof Response) return admitted;
      const { turn, context, calendar, facts, selectedRecord } = admitted;
      const anchor = calendarAnchor(calendar, timeZone);
      if (calendar || timeZone !== undefined) {
        turn.data = { today: anchor.today, timeZone: anchor.timeZone, ...turn.data };
      }
      const guidance = admitted.selectionInstructions
        ? [turn.instructions ?? instructions, admitted.selectionInstructions].filter(Boolean).join('\n')
        : (turn.instructions ?? instructions);
      return {
        ...turn,
        acknowledgement: turn.acknowledgement ? reply(turn.acknowledgement) : undefined,
        context: routingFacts(facts, selectedRecord),
        maxLength: turn.maxLength ?? maxLength,
        instructions: guidance,
        tools: context === null ? [] : bind(context, anchor, { instructions: guidance, data: turn.data }),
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
  M extends Connection,
  Source,
> = Pick<ReadRegistry<C, R>, 'tools'> & {
  model: M;
  request: Omit<RequestConnection<I, R>, 'provider' | 'models' | 'schema'> & {
    schema: { safeParse(value: unknown): { success: false } | { success: true; data: I } };
  } & Screen<C, R, F, S> &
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
    Q extends ConversationInput = ConversationInput,
  >(
    options: Registration<
      I,
      C,
      R,
      Facts,
      Scope,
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
    Q extends ConversationInput = ConversationInput,
  >(
    options: Registration<
      I,
      C,
      R,
      Facts,
      Scope,
      M,
      Extract<RequestSource<I, Q, HostTurn<C, R, Facts, Scope>, NoInfer<R>>, { transcript?: never }>
    >,
  ): RequestAgent<I, R, Facts, C>;
}
