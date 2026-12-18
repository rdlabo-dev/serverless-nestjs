import type { NoRunLimits } from '../usage/invocation.js';
import { checkDelivery, type Delivery as DeliveryOptions } from '../transport/delivery.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkHostAccess, type HostAuthorized } from '../agent/admission.js';
import { finishTurn } from '../agent/turn.js';
import type { RequestTurn } from '../agent/result.js';
import { deliveredReply, acceptsEvents, deliver, type Progress } from '../transport/delivery.js';
import { responseCode } from '../transport/errors.js';
import {
  requestBody,
  responseRunner,
  admitRequest,
  isTextPlan,
  type AssistantHandlerOptions,
  type RequestPlan,
} from '../agent/response.js';
import type { RequestPlanOptions } from './plan.js';
import type { StructuredPreset, StructuredProvider } from '../agent/structured.js';
import type { Tier } from '../routing/route-model.js';
import { resolveModels } from '../agent/response.js';
import type { DialogueMessage } from '../agent/structured-plan.js';
import { resolveReads } from './catalog.js';
import type { LookupPolicy, BoundRead } from '../tools/scoped-reads.js';
import { checkBudget } from '../usage/limits.js';
import { reservedResponseTokens, type ReservationOptions, type TokenAllowance } from '../usage/budget.js';
import type { Rates } from '../usage/contract.js';
import { agentError } from '../transport/errors.js';
import type { Memory } from '../context/compaction.js';
import { immediate, type ImmediateReply } from './immediate.js';
import { replyResponse } from '../transport/http.js';

export interface RequestCatalog<Reply extends object, Context extends object = object> extends Pick<
  RequestPlanOptions<BoundRead<Reply>>,
  | 'sharedData'
  | 'data'
  | 'maxLength'
  | 'maxFields'
  | 'maxValueLength'
  | 'descriptions'
  | 'instructions'
  | 'readInstructions'
> {
  /** Tools offered this turn: reads, proposals and reply tools. */
  tools: readonly BoundRead<Reply>[];
  /** Shared lookup configuration across `tools` (topic key, guidance). */
  lookup?: LookupPolicy;
  /** Localized reply for a standalone thank-you, without generation. */
  acknowledgement?: Reply;
  /** Fixed explanatory replies the classifier may select without generation. */
  constraints?: Record<string, { description: string; reply: Reply }>;
  /** Authorized dialogue including the latest user message. Omit for a single-message turn. */
  history?: readonly DialogueMessage[];
  /** Model-visible facts only. */
  context?: Context;
  /** Mark an existing subject on the first turn. */
  selected?: boolean;
  /** Discard broader memory while retaining the authorized dialogue. */
  isolated?: boolean;
}

type RequestInput = {
  controls?: RequestPlanOptions<never>['controls'];
  memory?: Memory;
  observations?: readonly { origin?: { id: string } }[];
};

/** One authorized turn: the catalog plus the user message and optional admission budget. */
export interface AuthorizedTurn<Reply extends object, Context extends object = object, Scope = string>
  extends RequestCatalog<Reply, Context>, HostAuthorized, NoRunLimits {
  /** The user's message for this turn. */
  message: string;
  /** Per-turn admission: `{ limitTokens, usedTokens? }` or atomic reservation options. */
  budget?: TokenAllowance | (ReservationOptions<Scope> & { maxOutputTokens?: never; maxTurnTokens?: never });
}

/** The resolved plan `assistant.plan(input)` returns for server-side inspection. */
export type PreparedRequest<Reply extends object, Context extends object> = RequestPlan<Reply> & {
  /** Exercise one enabled application read in a server test. No inference, billing or presentation. */
  read(name: string, args: unknown): ReturnType<BoundRead<Reply>['execute']>;
  /** Facts visible to the classifier for this turn. */
  classification: { context: (Context & { selectedRecord?: string }) | undefined };
};

/** Wire schema, admission gate and provider for a custom request. */
export type RequestModel =
  | { provider: StructuredPreset | undefined; models?: Partial<Record<Tier, string>> }
  | { provider: StructuredProvider; models: Record<Tier, string> };

export type RequestConnection<Input extends object, Reply extends object> = HostAuthorized &
  NoRunLimits & {
    onEvent?: import('../conversation/events.js').Observer;
  } & Pick<AssistantHandlerOptions<Input & RequestInput, Reply>, 'schema' | 'allow'> &
  RequestModel & {
    /** Per-model prices for cost-aware routing. */
    rates?: Rates;
    maxToolOutputBytes?: number;
    modelInputBytes?: Readonly<Record<string, number>>;
  };

export type RequestHandlerOptions<
  Input extends object,
  Reply extends object,
  Context extends object = object,
  Scope = string,
> = RequestConnection<Input, Reply> & {
  budget?: never;
  format?: (value: import('../tools/controls.js').Step) => Reply;
  /**
   * Build the authorized turn from validated input — never spread the request into it.
   * Return immediateReply(data) for success or an HTTP error Response.
   */
  tools(
    input: Input,
    host: object | null,
  ):
    | AuthorizedTurn<Reply, Context, Scope>
    | ImmediateReply<Reply>
    | Response
    | Promise<AuthorizedTurn<Reply, Context, Scope> | ImmediateReply<Reply> | Response>;
};

type Delivery = Omit<DeliveryOptions, 'signal'> & { onEvent?: never };
type HostContext<C extends object> = {
  /** Trusted services for prepare. Never inferred from the request body or exposed as routing facts. */
  context?: C | null;
};
export interface RequestAgent<Input, Reply extends object, Facts extends object = object, C extends object = object> {
  /** Validate and authorize a host request. Immediate HTTP replies skip inference. */
  run(
    input: Input,
    options?: HostAuthorized & NoRunLimits & HostContext<C> & { signal?: AbortSignal; budget?: never; onEvent?: never },
  ): Promise<RequestTurn<Reply> | Response>;
  /** Serve a `POST` request as JSON or, on an `Accept: text/event-stream` request, SSE. */
  handle(request: Request, delivery?: Delivery & HostContext<C>): Promise<Response>;
  /**
   * Resolve the plan without inference — runs `tools(input)` including any database reads.
   * For server-side tests; keep the result private.
   */
  plan(
    input: Input & RequestInput,
    options?: HostAuthorized & HostContext<C>,
  ): Promise<PreparedRequest<Reply, Facts> | Response>;
}

export function bindRequestHandler<
  Input extends object,
  Reply extends object,
  Context extends object = object,
  Scope = string,
>(options: RequestHandlerOptions<Input, Reply, Context, Scope>): RequestAgent<Input, Reply, Context> {
  checkDelivery(options);
  const { provider, schema, rates } = options;
  const gate = options.allow;
  const allow = typeof gate === 'function' ? gate.bind(options) : gate;
  async function resolve(input: Input & RequestInput, { context: host = null }: HostContext<object>) {
    if (!provider) return agentError('unavailable');
    if (host !== null && (typeof host !== 'object' || Array.isArray(host)))
      throw new TypeError('Expected a private request context or null');
    const turn = await options.tools(input, host);
    if (turn instanceof Response) {
      if (turn.status < 400 || turn.status >= 600)
        throw new TypeError('Return immediateReply(data) for success or a 4xx/5xx Response from prepare');
      return turn;
    }
    if (immediate in turn) return replyResponse(turn[immediate], { usage: { totalTokens: 0 } });
    checkHostAccess(turn);
    checkPlanLimits(turn);
    const {
      tools: sources,
      lookup: configured,
      message,
      budget,
      history = [],
      context,
      selected,
      isolated,
      constraints,
      acknowledgement,
      ...screen
    } = turn;
    checkBudget(budget);
    if (acknowledgement && constraints && Object.hasOwn(constraints, 'thanks'))
      throw new TypeError('Duplicate acknowledgement constraint');
    // Only custom screens use the optional Zod controls.
    const { acknowledgementTool, requestPlan, conversationContext } = await import('./plan.js');
    const closing: BoundRead<Reply> | undefined =
      acknowledgement && history.length > 1 ? acknowledgementTool(acknowledgement) : undefined;
    const settings: Omit<PreparedRequest<Reply, Context>, 'read'> = {
      message,
      onEvent: options.onEvent,
      models: resolveModels(provider, options.models),
      maxToolOutputBytes: options.maxToolOutputBytes,
      modelInputBytes: options.modelInputBytes,
      rates,
      constraints: acknowledgement
        ? {
            ...constraints,
            thanks: {
              description: 'Only thanks and acknowledgement without another request',
              reply: acknowledgement,
            },
          }
        : constraints,
      budget: budget && 'period' in budget ? reservedResponseTokens(budget) : budget,
      ...requestPlan({
        ...screen,
        controls: input.controls,
        format: options.format,
        closing,
        ...resolveReads(sources, configured),
      }),
      ...conversationContext({ history, context, selected, isolated, source: input }),
    };
    return { settings, sources };
  }
  async function plan(
    input: Input & RequestInput,
    host: HostContext<object> = {},
  ): Promise<PreparedRequest<Reply, Context> | Response> {
    checkDelivery(host);
    const resolved = await resolve(input, host);
    if (resolved instanceof Response) return resolved;
    const { settings, sources } = resolved;
    return {
      ...settings,
      async read(name, args) {
        const tool = sources.find(source => source.name === name && !source.presentation);
        if (!tool) throw new TypeError('Unavailable read: ' + name);
        const call = { name, args };
        if (tool.validate && !(await tool.validate(call))) return;
        return tool.execute(call, {});
      },
    };
  }
  async function prepare(body: unknown, host: HostContext<object>) {
    const request = await admitRequest<Input & RequestInput, Reply>(body, {
      schema,
      provider,
      allow,
      async configure(input) {
        const resolved = await resolve(input, host);
        return resolved instanceof Response ? resolved : resolved.settings;
      },
    });
    if (request instanceof Response) return request;
    const { message, settings } = request;
    if (isTextPlan(settings)) throw new TypeError('Expected a reply tool');
    const { invoke } = responseRunner<Reply>(settings);
    return (signal?: AbortSignal, progress?: Progress) => invoke(message, signal, { progress });
  }
  return {
    plan,
    async run(input, options = {}) {
      checkDelivery(options);
      for (const key of ['calendar', 'threadId', 'onEvent', 'ephemeral', 'output', 'storage', 'execution', 'timeZone'])
        if (key in options) throw new TypeError('Unsupported request setting: ' + key);
      const { signal } = options;
      if (signal !== undefined && typeof signal?.throwIfAborted !== 'function')
        throw new TypeError('Expected an AbortSignal');
      if (signal?.aborted) return agentError('cancelled');
      const execute = await prepare(input, options);
      if (execute instanceof Response) return execute;
      const result = await execute(signal);
      const { reply, runId } = result;
      const id = crypto.randomUUID();
      if (reply instanceof Response) {
        const errorCode = signal?.aborted ? 'cancelled' : responseCode(reply);
        return {
          ...finishTurn(id, result, { errorCode, maxStepsReached: result.maxStepsReached, denial: reply }),
          runId,
        } as RequestTurn<Reply>;
      }
      const text = 'message' in reply && typeof reply.message === 'string' ? reply.message : '';
      const turn = finishTurn(id, result, { text, structured: { data: reply } });
      turn.runId = runId;
      turn.toResponse = () => deliveredReply(result);
      return turn as RequestTurn<Reply>;
    },
    handle(request, delivery = {}) {
      checkDelivery(delivery);
      if ('onEvent' in delivery) throw new TypeError('Register onEvent on the agent');
      return serve(request, delivery);
    },
  };
  async function serve(request: Request, { context, ...delivery }: Delivery & HostContext<object>) {
    const input = await requestBody(request);
    if (input instanceof Response) return input;
    const execute = await prepare(input, { context });
    if (execute instanceof Response) return execute;
    return deliver(
      execute,
      { ...delivery, signal: request.signal, stream: delivery.stream ?? acceptsEvents(request) },
      false,
    );
  }
}
