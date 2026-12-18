import { validateInput } from '../utils/validate.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import {
  checkDelivery,
  type Delivery as Transport,
  deliveredReply,
  acceptsEvents,
  deliver,
  type Progress,
} from '../transport/delivery.js';
import {
  checkHostAccess,
  checkNoRequest,
  checkOrchestration,
  snapshotOptions,
  type HostAuthorized,
} from '../agent/admission.js';
import { checkPlanLimits, type NoRunLimits } from '../usage/invocation.js';
import { finishTurn } from '../agent/turn.js';
import type { RequestTurn } from '../types/result.js';
import { agentError, responseCode } from '../transport/errors.js';
import { responseRunner, responseBudget, resolveModels, type ResponsePlan } from '../agent/response.js';
import type { RequestPlanOptions } from './plan.js';
import type { StructuredPreset, StructuredProvider } from '../agent/structured.js';
import type { DialogueMessage } from '../types/structured-plan.js';
import { prepareReads, type BoundRead, type ReadRegistry } from './reads.js';
import { screenReply, type Step } from '../tools/controls.js';
import { calendarAnchor } from '../tools/calendar.js';
import type { ExecutionOptions } from '../agent/request.js';

type ScreenInput = { message: string; controls?: RequestPlanOptions<never>['controls'] };
type HostContext<C extends object> = HostAuthorized &
  NoRunLimits &
  Pick<ExecutionOptions, 'ephemeral' | 'calendar'> & {
    /** Omitted or null disables application reads. Never taken from the body. */
    context?: C | null;
    /** Prior authorized messages, excluding the current question. */
    history?: readonly DialogueMessage[];
  };
type Delivery = Omit<Transport, 'signal'>;
type RequestPlan = Omit<ResponsePlan<Step>, 'provider'> & { message: string };
type PreparedRequest = Pick<RequestPlan, 'message' | 'tools' | 'data'> & {
  read(name: string, args: unknown): ReturnType<BoundRead<Step>['execute']>;
};
export interface RequestAgent<Input, C extends object = object> {
  run(input: Input, options?: HostContext<C> & { signal?: AbortSignal }): Promise<RequestTurn<Step> | Response>;
  handle(request: Request, options?: Delivery & HostContext<C>): Promise<Response>;
  plan(input: Input, options?: HostContext<C>): Promise<PreparedRequest | Response>;
}

const settings = [
  'model',
  'models',
  'tools',
  'request',
  'instructions',
  'budget',
  'onEvent',
  'rates',
  'maxToolOutputBytes',
  'modelInputBytes',
] as const;
type Screen<I, C extends object> = HostAuthorized &
  Pick<RequestPlan, Exclude<(typeof settings)[number], 'model' | 'models' | 'tools' | 'request'>> & {
    tools: ReadRegistry<C, Step>['tools'];
    request: StandardSchemaV1<I, ScreenInput>;
  } & (
    | { model: StructuredPreset; models?: Partial<StructuredPreset['models']> }
    | { model: StructuredProvider; models: StructuredPreset['models'] }
  );
export interface RequestFactory {
  <I, C extends object = object>(options: Screen<I, C>): RequestAgent<I, C>;
}

export function registerRequest(input: object): RequestAgent<unknown> {
  checkOrchestration(input);
  checkHostAccess(input);
  checkPlanLimits(input, true);
  checkNoRequest(input as Parameters<typeof checkNoRequest>[0]);
  const options = snapshotOptions(input as Screen<unknown, object>, settings);
  for (const key of Object.keys(options))
    if (!settings.some(name => name === key)) throw new TypeError('Unsupported request agent setting: ' + key);
  const {
    model: provider,
    models,
    tools,
    request,
    instructions,
    onEvent,
    rates,
    maxToolOutputBytes,
    modelInputBytes,
  } = options;
  const schema = request?.['~standard'];
  if (schema?.version !== 1 || typeof schema.validate !== 'function' || 'prepare' in request || 'allow' in request)
    throw new TypeError('Use a Standard Schema for request. Remove prepare and allow.');
  const budget = responseBudget<Step>(options);
  const bind = prepareReads<object, Step>({ tools, reply: screenReply });
  const tiers = resolveModels(provider, models);
  async function resolve(body: unknown, host: HostContext<object>) {
    checkDelivery(host);
    checkOrchestration(host);
    checkNoRequest(host as Parameters<typeof checkNoRequest>[0]);
    const { context, history = [], calendar, ephemeral } = host;
    if (context != null && (typeof context !== 'object' || Array.isArray(context)))
      throw new TypeError('Expected a private request context or null');
    const result = await validateInput(request, body, schema);
    if (result.issues || typeof result.value?.message !== 'string' || !result.value.message.trim())
      return agentError('invalid_request');
    const { message, controls } = result.value;
    const anchor = calendarAnchor(calendar);
    const data = calendar ? { ...ephemeral, today: anchor.today, timeZone: anchor.timeZone } : ephemeral;
    const sources = context == null ? [] : bind(context, anchor, { instructions, data });
    const { requestPlan, conversationContext, InvalidControls } = await import('./plan.js');
    let screen;
    try {
      screen = requestPlan({ instructions, controls, data, reads: sources });
    } catch (error) {
      if (error instanceof InvalidControls) return agentError('invalid_request');
      throw error;
    }
    const plan: RequestPlan = {
      message,
      models: tiers,
      budget,
      onEvent,
      rates,
      maxToolOutputBytes,
      modelInputBytes,
      ...screen,
      ...conversationContext({ history: [...history, { role: 'user', content: message }], data }),
    };

    return { plan, sources };
  }

  async function plan(input: unknown, host: HostContext<object> = {}): Promise<PreparedRequest | Response> {
    const resolved = await resolve(input, host);
    if (resolved instanceof Response) return resolved;
    return {
      message: resolved.plan.message,
      tools: resolved.plan.tools,
      data: resolved.plan.data,
      async read(name, args) {
        const tool = resolved.sources.find(source => source.name === name);
        if (!tool) throw new TypeError('Unavailable read: ' + name);
        const call = { name, args };
        if (tool.validate && !(await tool.validate(call))) return;
        return tool.execute(call, {});
      },
    };
  }
  async function execution(input: unknown, host: HostContext<object>) {
    const resolved = await resolve(input, host);
    if (resolved instanceof Response) return resolved;
    const { message, ...plan } = resolved.plan;
    const { invoke } = responseRunner<Step>({ ...plan, provider });
    return (signal?: AbortSignal, progress?: Progress) => invoke(message, signal, { progress });
  }
  return {
    plan,
    async run(input, options = {}) {
      const { signal } = options;
      if (signal !== undefined && typeof signal?.throwIfAborted !== 'function')
        throw new TypeError('Expected an AbortSignal');
      if (signal?.aborted) return agentError('cancelled');
      const execute = await execution(input, options);
      if (execute instanceof Response) return execute;
      const result = await execute(signal);
      const { reply, runId } = result;
      const id = crypto.randomUUID();
      if (reply instanceof Response) {
        const errorCode = signal?.aborted ? 'cancelled' : responseCode(reply);
        return {
          ...finishTurn(id, result, { errorCode, maxStepsReached: result.maxStepsReached, denial: reply }),
          runId,
        } as RequestTurn<Step>;
      }
      const text = 'message' in reply && typeof reply.message === 'string' ? reply.message : '';
      const turn = finishTurn(id, result, { text, structured: { data: reply } });
      turn.runId = runId;
      turn.toResponse = () => deliveredReply(result);
      return turn as RequestTurn<Step>;
    },
    handle(request, delivery = {}) {
      checkDelivery(delivery);
      if ('onEvent' in delivery) throw new TypeError('Register onEvent on the agent');
      return serve(request, delivery);
    },
  };
  async function serve(request: Request, delivery: Delivery & HostContext<object>) {
    if (request.method !== 'POST') return agentError('method_not_allowed');
    let input: unknown;
    try {
      input = await request.json();
    } catch {
      return agentError('invalid_request');
    }
    const execute = await execution(input, delivery);
    if (execute instanceof Response) return execute;
    return deliver(
      execute,
      { ...delivery, signal: request.signal, stream: delivery.stream ?? acceptsEvents(request) },
      false,
    );
  }
}
