import { cachedTokens, FailedDecision } from '../failure.js';
import { gatewayUsage, record, type GatewayBinding, type GatewayUsage } from './usage.js';
import { defaultMaxOutputTokens } from '../../usage/limits.js';
import type { StructuredFactory } from '../../agent/structured.js';
import type { Tier, JevDecision } from '../../types/provider.js';

// Structural boundary so the core can compile and run without Workers types.
/** Workers AI gateway operations required for Jev decisions. */
export interface JevBinding extends GatewayBinding {
  /** Run the selected model through the configured gateway. */
  run(
    model: 'typesafe/jev-1.14.0',
    input: Record<string, unknown>,
    options: {
      returnRawResponse?: boolean;
      gateway: { id: string; skipCache: boolean; collectLog: boolean; requestTimeoutMs: number };
    },
  ): Promise<unknown>;
}

/** Jev decision function backed by the Workers AI gateway. */
export function workersJev(ai: JevBinding, gatewayId: string): JevDecision {
  return connectJev(ai, gatewayId);
}

function connectJev(ai: JevBinding, gatewayId: string, deadline = Infinity): JevDecision {
  const model = 'typesafe/jev-1.14.0';
  return async ({ state, questions }, signal) => {
    signal?.throwIfAborted();
    const requestTimeoutMs = Math.min(1800, deadline - Date.now());
    if (requestTimeoutMs < 1000) return new FailedDecision(new Error('Deadline exceeded'), model);
    const usage = gatewayUsage(ai, gatewayId, deadline);
    const response = await ai
      .run(
        model,
        { state, questions },
        {
          ...usage.options,
          gateway: { id: gatewayId, skipCache: true, collectLog: false, requestTimeoutMs },
        },
      )
      .then(raw => usage.read(raw))
      .catch(error => new FailedDecision(error, model));
    if (response instanceof FailedDecision) return response;
    const result = record(response) && 'result' in response ? response.result : response;
    const report = record(result) && record(result.usage) ? result.usage : {};
    const cost = await usage.cost(report.cost);
    const { input_tokens: inputTokens, output_tokens: outputTokens } = report;
    if (
      !record(result) ||
      typeof inputTokens !== 'number' ||
      typeof outputTokens !== 'number' ||
      ![inputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)
    )
      return new FailedDecision({ usage: { ...report, cost } }, model);
    return {
      answers: result.answers,
      model,
      inputTokens,
      outputTokens,
      cachedInputTokens: cachedTokens(report),
      tokens: inputTokens + outputTokens,
      ...(cost !== undefined && { cost }),
    };
  };
}

/** Workers AI operations required to generate responses. */
export interface ResponsesBinding extends GatewayBinding {
  /** Run the selected model through the configured gateway. */
  run(
    model: `openai/${string}`,
    input: Record<string, unknown>,
    options: {
      returnRawResponse?: boolean;
      gateway: { id: string; skipCache: boolean; collectLog: boolean; requestTimeoutMs: number };
    },
  ): Promise<unknown>;
}

// The application supplies model policy and its absolute deadline. Keep the
// Workers wire format out of the generic Responses transport.
/** Model policy and deadline for a Workers AI request. */
export interface WorkersRequestOptions {
  deadline?: number;
  timeoutMs?: number;
  /** Resolve the request settings for a model. */
  settings(model: string): { effort: 'low' | 'medium' | 'high'; maxOutputTokens: number };
}

/** Request overrides and the default generation output limit. */
export interface WorkersProviderOptions extends Partial<WorkersRequestOptions> {
  /** Shared duration for one provider connection, separate from the per-call timeout. */
  deadlineMs?: number;
  maxOutputTokens?: number;
}

/** Convert a generation request to the Workers AI Responses format. */
export function workersResponsesRequest(
  ai: ResponsesBinding,
  gatewayId: string,
  options: WorkersRequestOptions,
): (model: string, body: object) => Promise<unknown> {
  const request = responsesRequest(ai, gatewayId, options);
  return (model: string, body: object) => request(model, body, gatewayUsage(ai, gatewayId, options.deadline));
}

function responsesRequest(ai: ResponsesBinding, gatewayId: string, options: WorkersRequestOptions) {
  return async (model: string, body: object, usage: GatewayUsage) => {
    const requestTimeoutMs = Math.min(options.timeoutMs ?? 30_000, (options.deadline ?? Infinity) - Date.now());
    if (requestTimeoutMs < 1000) return null;
    const { effort, maxOutputTokens } = options.settings(model);
    const cap =
      'max_output_tokens' in body && typeof body.max_output_tokens === 'number'
        ? Math.min(body.max_output_tokens, maxOutputTokens)
        : maxOutputTokens;
    if (!Number.isSafeInteger(cap) || cap < 1) throw new RangeError('Invalid output limit');
    const raw = await ai.run(
      `openai/${model}`,
      { ...body, reasoning: { effort }, max_output_tokens: cap },
      { ...usage.options, gateway: { id: gatewayId, requestTimeoutMs, skipCache: true, collectLog: false } },
    );
    return usage.read(raw, 'stream' in body && body.stream === true);
  };
}

// Lazy loading keeps the binding-only Jev helper usable without Responses dependencies.
/** Workers AI binding supporting both decisions and generation. */
export type WorkersProviderBinding = JevBinding & ResponsesBinding;
/** Structured provider (Jev + Responses transport) backed by Workers bindings. */
export function workersProvider(
  ai: WorkersProviderBinding,
  gatewayId: string,
  options: WorkersProviderOptions = {},
): StructuredFactory & { models: Record<Tier, string>; supportsMaxOutputTokens: true } {
  const { deadlineMs, deadline: absolute } = options;
  if (deadlineMs !== undefined && (absolute !== undefined || !Number.isSafeInteger(deadlineMs) || deadlineMs < 1))
    throw new RangeError('Supply one positive provider deadline');
  const connect: StructuredFactory = models => {
    const deadline = deadlineMs === undefined ? absolute : Date.now() + deadlineMs;
    const max = options.maxOutputTokens ?? defaultMaxOutputTokens;
    if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('Invalid output limit');
    const request = responsesRequest(ai, gatewayId, {
      deadline,
      timeoutMs: options.timeoutMs,
      settings:
        options.settings ??
        (model =>
          model === models.routine
            ? { effort: 'low', maxOutputTokens: Math.ceil(max / 2) }
            : { effort: 'medium', maxOutputTokens: max }),
    });
    return {
      jev: connectJev(ai, gatewayId, deadline),
      async transport(query, selected) {
        const { responsesTransport } = await import('../responses.js');
        const usage = gatewayUsage(ai, gatewayId, deadline);
        const result = await responsesTransport((model, body) => request(model, body, usage))(query, selected);
        const cost = await usage.cost(result.cost);
        return cost === undefined ? result : { ...result, cost };
      },
    };
  };
  return Object.assign(connect, {
    supportsMaxOutputTokens: true as const,
    models: { routine: 'gpt-6-luna', reasoning: 'gpt-6.1-terra', advanced: 'gpt-6.2-astra' },
  });
}
