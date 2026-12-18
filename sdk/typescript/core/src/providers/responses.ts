import policy from '../loop/policy.js';
import { record } from '../utils/json.js';
import { rejectBatch } from './inference.js';
import { providerFailure, failureUsage } from './failure.js';
import { reportedCost } from '../usage/cost.js';
import type { StructuredTransport } from '../types/provider.js';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { z } from 'zod';

// Serialize a provider-neutral tool definition onto the Responses API wire shape.
export function toResponsesTool(def: { name: string; description: string; parameters: object; strict?: boolean }) {
  return {
    type: 'function' as const,
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    strict: def.strict ?? true,
  };
}

const count = z.number().int().nonnegative();
const usage = z.object({
  usage: z.object({
    total_tokens: count,
    cost: z.unknown().transform(reportedCost).optional(),
    input_tokens_details: z.object({ cached_tokens: count }).optional().catch(undefined),
    input_tokens: count.optional().catch(undefined),
    output_tokens: count.optional().catch(undefined),
  }),
});

const output = z.object({
  status: z.literal('completed'),
  output: z
    .array(
      z.union([
        z.object({ type: z.literal('reasoning') }),
        z.object({
          type: z.literal('function_call'),
          call_id: z.string().optional(),
          name: z.string(),
          arguments: z.string(),
        }),
      ]),
    )
    .transform(items => items.filter(item => item.type === 'function_call'))
    .refine(calls => calls.length > 0),
});

// Only announce a function name. Its arguments and answer are usable after completion and validation.
async function readResponsesStream(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  selected: (name: string) => Promise<void>,
): Promise<unknown> {
  const events = stream.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream());
  for await (const { data } of events) {
    if (data === '[DONE]') {
      break;
    }
    const event = JSON.parse(data);
    if (
      event.type === 'response.output_item.added' &&
      event.item?.type === 'function_call' &&
      typeof event.item.name === 'string'
    ) {
      // Finish reading usage even when the client disconnects during this model call.
      await selected(event.item.name).catch(() => undefined);
    }
    if (['response.completed', 'response.incomplete', 'response.failed'].includes(event.type)) {
      return event.response;
    }
  }
  return null;
}

/** Parse one Responses API body into an `Inference`, tolerating SDK variations. */
export function singleCallResult(body: unknown, requiredName?: string): Awaited<ReturnType<StructuredTransport>> {
  return callResult(body, requiredName, 1);
}
function callResult(
  body: unknown,
  requiredName: string | undefined,
  maximum: number,
): Awaited<ReturnType<StructuredTransport>> {
  const reported = usage.safeParse(body).data?.usage;
  const tokens = reported?.total_tokens;
  const failure = providerFailure(body);
  if (tokens === undefined) {
    if (failure) return failure;
    return { status: 'unavailable', ...failureUsage(body) };
  }
  const sample = {
    tokens,
    ...(reported?.cost !== undefined && { cost: reported.cost }),
    cachedInputTokens: reported?.input_tokens_details?.cached_tokens,
    inputTokens: reported?.input_tokens,
    outputTokens: reported?.output_tokens,
  };
  if (failure) return { ...failure, ...sample };
  const results = output.safeParse(body).data?.output;
  if (!results) {
    // Wire metadata can be invalid while the tool name and arguments are intact.
    // Inspect the raw proposals only for conflicts, never for dispatch.
    const raw = record(body) && Array.isArray(body.output) ? body.output : [];
    return rejectBatch({ status: 'calls', ...sample, calls: [] }, raw);
  }
  if (results.length > maximum || results.some(r => requiredName !== undefined && r.name !== requiredName))
    return rejectBatch(
      {
        status: 'calls',
        ...sample,
        calls: [],
        rejection: results.length > maximum ? 'multiple_calls' : 'unavailable',
      },
      results,
    );
  try {
    return {
      status: 'calls',
      ...sample,
      calls: results.map(r => ({
        name: r.name,
        args: JSON.parse(r.arguments),
        ...(r.call_id !== undefined && { id: r.call_id }),
      })),
    };
  } catch {
    return rejectBatch({ status: 'calls', ...sample, calls: [], rejection: 'invalid_arguments' }, results);
  }
}

function isStream(body: unknown): body is Parameters<typeof readResponsesStream>[0] {
  return !!body && typeof body === 'object' && 'pipeThrough' in body && typeof body.pipeThrough === 'function';
}

// Inject the provider request so credentials, gateway and model-specific
// settings stay with the host. No Workers binding is required here.
export function responsesTransport(
  request: (
    model: string,
    body: {
      input: unknown[];
      tools: ReturnType<typeof toResponsesTool>[];
      parallel_tool_calls: boolean;
      tool_choice: 'required' | { type: 'function'; name: string };
      stream?: true;
      max_output_tokens?: number;
      store: false;
    },
  ) => Promise<unknown>,
): StructuredTransport {
  return async (
    { model, input, tools, required, maxOutputTokens, maxParallelReads = policy.defaultParallelReads },
    selected,
  ) => {
    try {
      const body = await request(model, {
        input,
        tools: tools.map(toResponsesTool),
        tool_choice: required ? { type: 'function', name: required } : 'required',
        parallel_tool_calls: maxParallelReads > 1,
        ...(maxOutputTokens !== undefined && { max_output_tokens: maxOutputTokens }),
        ...(selected && { stream: true as const }),
        store: false,
      }).then(body => (selected && isStream(body) ? readResponsesStream(body, selected) : body));
      return callResult(body, required, maxParallelReads);
    } catch (error) {
      return providerFailure(error) ?? { status: 'unavailable', ...failureUsage(error) };
    }
  };
}
