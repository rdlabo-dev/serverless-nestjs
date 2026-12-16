import { wireValue, omittedOutputs, outputLimit } from '../../context/outputs.js';
import { reportedCost, tokenCount } from '../../usage/cost.js';
import { jsonSchema, tool } from 'ai';
import type { JSONValue, LanguageModel, ModelMessage, ToolSet, generateText } from 'ai';
import { invalidCallIds } from '../../loop/turn.js';
import type { Inference, Item } from '../../loop/turn.js';
import type { Sample } from '../../usage/accounting.js';

export type GenerationUsage = Pick<
  Sample,
  'tokens' | 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cost' | 'usageStatus'
> & {
  model: string;
};

/** Normalize AI SDK usage fields into a metered `Sample` shape. */
export function aiSdkUsage(
  model: LanguageModel,
  result: Pick<Awaited<ReturnType<typeof generateText>>, 'totalUsage' | 'providerMetadata'> & {
    usage?: { raw?: unknown };
  },
): GenerationUsage {
  const usage = result.totalUsage;
  const metadata = result.providerMetadata;
  // The runtime calls generateText once per step. The SDK may strip raw
  // provider fields from totalUsage while retaining them on the step.
  const cost = [metadata?.gateway, metadata?.openrouter?.usage, metadata?.cloudflare, usage.raw, result.usage?.raw]
    .map((source) => (source && typeof source === 'object' && 'cost' in source ? reportedCost(source.cost) : undefined))
    .find((value) => value !== undefined);
  const raw = result.usage?.raw ?? usage.raw;
  const total = raw && typeof raw === 'object' && 'total_tokens' in raw ? tokenCount(raw.total_tokens) : undefined;
  // OpenRouter's SDK synthesizes zero counts even when usage is absent.
  const missing = metadata?.openrouter && !raw && usage.totalTokens === 0;
  return {
    model: typeof model === 'string' ? model : model.modelId,
    tokens: total ?? usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
    ...((missing || (total === undefined && (usage.inputTokens === undefined || usage.outputTokens === undefined))) && {
      usageStatus: 'unknown' as const,
    }),
    inputTokens: missing ? undefined : usage.inputTokens,
    ...(usage.inputTokenDetails?.cacheReadTokens && { cachedInputTokens: usage.inputTokenDetails.cacheReadTokens }),
    outputTokens: missing ? undefined : usage.outputTokens,
    cost,
  };
}

// Convert provider-neutral tool definitions into emit-only AI SDK tools. The
// SDK proposes calls; runTurn validates and executes them itself, so no
// execute handler is attached.
export function offerOnly(def: { description?: string; parameters: object; strict?: boolean }) {
  return tool({
    description: def.description,
    inputSchema: jsonSchema(def.parameters as Parameters<typeof jsonSchema>[0]),
    ...(def.strict !== undefined && { strict: def.strict }),
  });
}

export function toAiSdkTools(
  defs: readonly { name: string; description: string; parameters: object; strict?: boolean }[],
): ToolSet {
  return Object.fromEntries(defs.map((def) => [def.name, offerOnly(def)]));
}

type Awaitable<T> = T | PromiseLike<T>;

// Map a generateText/streamText result onto the runtime contract. Every
// emitted call is returned — the loop marks unoffered or invalid ones in the
// trajectory rather than dropping them silently. Fields may be PromiseLike
// (streamText) and are awaited before the mapping; totalUsage (all steps)
// wins over usage (the last step only). A truncated or failed completion
// never yields executable calls: 'length' marks every call invalid so the
// loop retries, while 'error'/'content-filter' report unavailable.
export async function fromAiSdkResult(result: {
  toolCalls?: Awaitable<
    | readonly {
        toolCallId?: string;
        toolName: string;
        input: unknown;
        invalid?: boolean;
        providerExecuted?: boolean;
      }[]
    | undefined
  >;
  // Provider-executed results are reattached to their calls so the recorded
  // trajectory carries the provider's own output.
  toolResults?: Awaitable<
    readonly { toolCallId?: string; toolName: string; output: unknown; providerExecuted?: boolean }[] | undefined
  >;
  // Provider-executed failures surface as `tool-error` parts in `content`
  // (toolResults only carries successes); they are reattached the same way
  // so the recorded trajectory — and what the next step re-sends — keeps
  // the provider's error instead of a placeholder.
  content?: Awaitable<readonly { type: string; toolCallId?: string; toolName?: string; error?: unknown }[] | undefined>;
  text?: Awaitable<string | undefined>;
  finishReason?: Awaitable<string | undefined>;
  usage?: Awaitable<{ totalTokens?: number } | undefined>;
  totalUsage?: Awaitable<{ totalTokens?: number } | undefined>;
}): Promise<Inference> {
  const [toolCalls, toolResults, content, text, finishReason, usage, totalUsage] = await Promise.all([
    result.toolCalls,
    result.toolResults,
    result.content,
    result.text,
    result.finishReason,
    result.usage,
    result.totalUsage,
  ]);
  const tokens = totalUsage?.totalTokens ?? usage?.totalTokens ?? 0;
  if (finishReason === 'error' || finishReason === 'content-filter') {
    return { status: 'unavailable', tokens };
  }
  const truncated = finishReason === 'length';
  // `error` is unknown — a circular or unserializable value must still
  // describe to a string rather than throw the conversion (and the turn's
  // recorded calls and usage) away.
  const describeError = (error: unknown): string => {
    if (typeof error === 'string') {
      return error;
    }
    try {
      if (error instanceof Error) {
        return error.message || String(error);
      }
      const serialized = JSON.stringify(error);
      if (serialized !== undefined) {
        return serialized;
      }
      return String(error);
    } catch {
      try {
        return String(error);
      } catch {
        return 'provider_executed';
      }
    }
  };
  // Only remote results need ID matching here. The turn checks all IDs before local dispatch.
  const invalid = !truncated && toolCalls?.some(call => call.providerExecuted)
    ? invalidCallIds(toolCalls.map(call => call.toolCallId))
    : undefined;
  const calls = (toolCalls ?? []).map((call) => {
    // A truncated response is unvalidated: nothing in it executes and
    // partial provider-executed results do not replay.
    const id = call.toolCallId;
    const eligible = !truncated && call.providerExecuted === true && id !== undefined && !invalid?.has(id);
    const successes = eligible ? (toolResults?.filter((result) => result.toolCallId === id) ?? []) : [];
    const failures = eligible
      ? (content?.filter((part) => part.type === 'tool-error' && part.toolCallId === id) ?? [])
      : [];
    const unique = successes.length + failures.length === 1;
    const providerResult = unique && successes[0]?.toolName === call.toolName ? successes[0] : undefined;
    const providerError =
      unique && (failures[0]?.toolName === undefined || failures[0].toolName === call.toolName)
        ? failures[0]
        : undefined;
    return {
      name: call.toolName,
      args: call.input,
      ...(call.toolCallId !== undefined && { id: call.toolCallId }),
      // A truncated response is unvalidated and an `invalid` call failed the
      // provider's own schema check — neither is a local execution candidate.
      ...((truncated || call.invalid === true) && { invalid: true }),
      ...(!truncated && call.providerExecuted === true && { providerExecuted: true }),
      ...(providerResult !== undefined && { result: providerResult.output }),
      ...(providerError !== undefined && { error: describeError(providerError.error) }),
    };
  });
  if (calls.length > 0) {
    return { status: 'calls', tokens, calls };
  }
  if (!truncated && text) {
    return { status: 'answer', tokens, answer: text };
  }
  return tokens > 0 ? { status: 'calls', tokens, calls: [] } : { status: 'unavailable', tokens: 0 };
}

type Output = Extract<Item, { kind: 'output' }>;

// Bound only the representation sent back to the model. A partial JSON
// document could silently change the meaning of a count or financial total.
function feedback(
  output: Output | undefined,
  remote: boolean,
  omitted?: { completed: true; outputOmitted: true; originalBytes: number },
) {
  let error = output?.error;
  if (error === undefined && output?.result === undefined) error = 'missing_tool_result';
  if (omitted) {
    if (error === undefined) return { type: 'json', value: omitted } as const;
    error = 'tool_error_details_omitted';
  }
  if (error !== undefined)
    return remote ? ({ type: 'error-json', value: error } as const) : ({ type: 'error-text', value: error } as const);
  return { type: 'json', value: wireValue(output?.result) as JSONValue } as const;
}

// A call ID is scoped to one inference. Never borrow evidence from another
// step or tool, or replay an unpaired result as a successful observation.
export function toModelMessages(items: readonly Item[], maxToolOutputBytes?: number): ModelMessage[] {
  const paired: { output: Output; remote: boolean; part: { output: ReturnType<typeof feedback> } }[] = [];
  const messages: ModelMessage[] = [];
  let step: number | undefined;
  const calls = new Map<string, Extract<Item, { kind: 'call' }> | null>();
  const outputs = new Map<string, Output | undefined>();
  function flush() {
    const content: Extract<ModelMessage, { role: 'assistant' }>['content'] = [];
    const local: ModelMessage[] = [];
    for (const [id, call] of calls) {
      if (!call) continue;
      const remote = call.providerExecuted === true;
      content.push({
        type: 'tool-call',
        toolCallId: id,
        toolName: call.name,
        input: call.args,
        ...(remote && { providerExecuted: true }),
      });
      const output = outputs.get(id);
      const part = {
        type: 'tool-result' as const,
        toolCallId: id,
        toolName: call.name,
        output: feedback(output, remote),
      };
      if (output && maxToolOutputBytes !== undefined) paired.push({ output, remote, part });
      if (remote) content.push(part);
      else local.push({ role: 'tool', content: [part] });
    }
    if (content.length) messages.push({ role: 'assistant', content }, ...local);
    calls.clear();
    outputs.clear();
  }
  for (const item of items) {
    if (item.kind === 'call') {
      if (item.step !== step) flush();
      step = item.step;
      if (item.id?.trim()) calls.set(item.id, calls.has(item.id) ? null : item);
    } else if (item.kind === 'output') {
      const id = item.callId;
      if (id && calls.get(id)?.name === item.name) outputs.set(id, outputs.has(id) ? undefined : item);
    } else {
      flush();
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: typeof item.value === 'string' ? item.value : JSON.stringify(item.value) }],
      });
    }
  }
  flush();
  // Only paired results compete for space. An orphan cannot hide valid evidence.
  if (maxToolOutputBytes !== undefined) {
    const omitted = omittedOutputs(
      paired,
      ({ part }) => part.output.value,
      outputLimit(maxToolOutputBytes),
    );
    for (const [{ part, output, remote }, notice] of omitted) part.output = feedback(output, remote, notice);
  }
  return messages;
}
