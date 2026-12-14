import { jsonBytes } from '../context/outputs.js';
import { requestFailed } from '../providers/failure.js';
import { restrictInference, type turnGeneration } from './generation.js';
import type { Inference } from './turn.js';
import type { usageLedger } from '../usage/accounting.js';
export interface Declaration {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
}

export interface StructuredQuery {
  input: unknown[];
  tools: readonly Declaration[];
  required?: string;
}

export type StructuredTransport = (
  query: StructuredQuery & { model: string; maxOutputTokens?: number; maxParallelReads?: number },
  selected?: (name: string) => Promise<void>,
) => Promise<
  Inference & {
    usageStatus?: import('../usage/accounting.js').UsageStatus;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    cost?: number;
  }
>;

// Both compaction and generation are billable even if the result is
// rejected or the caller cancels while the provider is working.
export function structuredInference(
  transport: StructuredTransport,
  routine: string,
  ledger: ReturnType<typeof usageLedger>,
  limits: ReadonlyMap<string, number>,
  signal?: AbortSignal,
  maxOutputTokens?: number,
  maxParallelReads = 1,
) {
  async function invoke(stage: 'compact' | 'generate', ...args: Parameters<StructuredTransport>) {
    let result: Awaited<ReturnType<StructuredTransport>>;
    try {
      const [query, selected] = args;
      result = await transport(maxOutputTokens === undefined ? query : { ...query, maxOutputTokens }, selected);
    } catch (error) {
      result = requestFailed(error, (usage) =>
        ledger.add({ stage, model: args[0].model, ...usage }, signal?.aborted ? 'cancelled' : 'failed'),
      );
    }
    const { tokens, inputTokens, cachedInputTokens, outputTokens, cost } = result;
    ledger.add(
      {
        stage,
        ...(result.usageStatus && { usageStatus: result.usageStatus }),
        ...(result.status === 'unavailable' && result.reason && { failure: result.reason }),
        model: args[0].model,
        tokens,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        cost,
      },
      signal?.aborted ? 'cancelled' : result.status === 'unavailable' ? 'failed' : undefined,
    );
    return result;
  }
  async function summarize(system: string, prompt: string) {
    const model = routine;
    const name = 'save_summary';
    const input = [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ];
    const limit = limits.get(model);
    if (limit !== undefined && jsonBytes(input) > limit) return;
    const result = await invoke('compact', {
      model,
      input,
      required: name,
      tools: [
        {
          name,
          description: 'Return the updated handoff.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: { summary: { type: 'string' } },
            required: ['summary'],
          },
        },
      ],
    });

    if (signal?.aborted || result.status !== 'calls' || result.calls.length !== 1) return;
    const call = result.calls[0]!;
    if (
      call.name !== name ||
      call.invalid ||
      call.providerExecuted ||
      !call.args ||
      typeof call.args !== 'object' ||
      !('summary' in call.args)
    )
      return;
    return call.args.summary;
  }
  function generator(modelForAttempt: (attempt: number) => string, generation: ReturnType<typeof turnGeneration>) {
    return async function generate(
      query: StructuredQuery,
      step: number,
      selected?: Parameters<StructuredTransport>[1],
    ) {
      const model = modelForAttempt(step);
      const result = await generation.run({ model, messages: query.input }, () =>
        invoke(
          'generate',
          { ...query, input: query.input.slice(), model, ...(maxParallelReads > 1 && { maxParallelReads }) },
          selected,
        ),
      );

      const allowed = query.tools.map((tool) => tool.name);
      return restrictInference(
        result,
        query.required ? allowed.filter((name) => name === query.required) : allowed,
        maxParallelReads,
      );
    };
  }
  return { summarize, generator };
}
