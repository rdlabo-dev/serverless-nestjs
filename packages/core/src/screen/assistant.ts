import { handleAssistant, type AssistantHandlerOptions, type RequestPlan } from '../agent/response.js';
import { acknowledgementTool, screenPlan, conversationContext, type ScreenOptions } from './plan.js';
import type { StructuredPreset, StructuredProvider } from '../agent/structured.js';
import type { Tier } from '../routing/route-model.js';
import { resolveModels } from '../agent/response.js';
import type { DialogueMessage } from '../agent/structured-plan.js';
import { resolveScreenTools } from './catalog.js';
import type { ScreenLookup, ScreenOperation } from '../tools/scoped-reads.js';
import { checkBudget } from '../usage/limits.js';
import { reservedResponseTokens, type ReservationOptions, type TokenAllowance } from '../usage/budget.js';
import type { Rates } from '../usage/accounting.js';
import { assistantError } from '../transport/errors.js';
import type { Memory } from '../context/compaction.js';

export interface ScreenCatalog<Reply extends object, Context extends object = object> extends Pick<
  ScreenOptions<ScreenOperation<Reply>>,
  'data' | 'maxLength' | 'maxFields' | 'maxValueLength' | 'descriptions' | 'instructions' | 'readInstructions'
> {
  /** Tools offered this turn: reads, proposals and reply tools. */
  tools: readonly ScreenOperation<Reply>[];
  /** Shared lookup configuration across `tools` (topic key, guidance). */
  lookup?: ScreenLookup;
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

type ScreenInput = {
  controls?: ScreenOptions<never>['controls'];
  memory?: Memory;
  observations?: readonly { origin?: { id: string } }[];
};

/** One authorized turn: the catalog plus the user message and optional admission budget. */
export interface ScreenTurn<
  Reply extends object,
  Context extends object = object,
  Scope = string,
> extends ScreenCatalog<Reply, Context> {
  /** The user's message for this turn. */
  message: string;
  /** Per-turn admission: `{ limitTokens, usedTokens? }` or atomic reservation options. */
  budget?: TokenAllowance | ReservationOptions<Scope>;
}

/** The resolved plan `assistant.plan(input)` returns for server-side inspection. */
export type ScreenPlan<Reply extends object, Context extends object> = RequestPlan<Reply> & {
  /** Facts visible to the classifier for this turn. */
  classification: { context: Context | undefined };
};

/** Wire schema, admission gate and provider for a screen assistant. */
export type ScreenConnection<Input extends object, Reply extends object> = Pick<
  AssistantHandlerOptions<Input & ScreenInput, Reply>,
  'schema' | 'allow'
> &
  (
    | { provider: StructuredPreset | undefined; models?: Partial<Record<Tier, string>> }
    | { provider: StructuredProvider; models: Record<Tier, string> }
  ) & {
    /** Per-model prices for cost-aware routing. */
    rates?: Rates;
    maxToolOutputBytes?: number;
    modelInputBytes?: Readonly<Record<string, number>>;
  };

export type ScreenAssistantOptions<
  Input extends object,
  Reply extends object,
  Context extends object = object,
  Scope = string,
> = ScreenConnection<Input, Reply> & {
  /**
   * Build the authorized turn from validated input — never spread the request into it.
   * Return a ready `Response` for an immediate reply.
   */
  tools(
    input: Input,
  ): Promise<ScreenTurn<Reply, Context, Scope> | Response> | ScreenTurn<Reply, Context, Scope> | Response;
};

type Delivery = Pick<AssistantHandlerOptions<unknown>, 'defer' | 'errorStatus' | 'stream'>;
export interface ScreenAssistant<Input, Reply extends object, Context extends object = object> {
  /** Serve a `POST` request as JSON or, on an `Accept: text/event-stream` request, SSE. */
  handle(request: Request, delivery?: Delivery): Promise<Response>;
  /**
   * Resolve the plan without inference — runs `tools(input)` including any database reads.
   * For server-side tests; keep the result private.
   */
  plan(input: Input & ScreenInput): Promise<ScreenPlan<Reply, Context> | Response>;
}

export function createScreenAssistant<
  Input extends object,
  Reply extends object,
  Context extends object = object,
  Scope = string,
>(options: ScreenAssistantOptions<Input, Reply, Context, Scope>): ScreenAssistant<Input, Reply, Context> {
  const { provider, schema, rates } = options;
  const gate = options.allow;
  const allow = typeof gate === 'function' ? gate.bind(options) : gate;
  async function plan(input: Input & ScreenInput): Promise<ScreenPlan<Reply, Context> | Response> {
    if (!provider) return assistantError('unavailable');
    const turn = await options.tools(input);
    if (turn instanceof Response) return turn;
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
    return {
      message,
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
      ...screenPlan({
        ...screen,
        controls: input.controls,
        closing: acknowledgement && history.length > 1 ? acknowledgementTool(acknowledgement) : undefined,
        ...resolveScreenTools(sources, configured),
      }),
      ...conversationContext({ history, context, selected, isolated, source: input }),
    };
  }
  return {
    plan,
    handle: (request, delivery) =>
      handleAssistant<Input & ScreenInput, Reply>(request, { ...delivery, provider, schema, allow, configure: plan }),
  };
}
