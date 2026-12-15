import { generateText, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import { aiSdkUsage, fromAiSdkResult } from './messages.js';
import { requestFailed } from '../failure.js';
import type { usageLedger } from '../../usage/accounting.js';
import type { turnGeneration } from '../../loop/generation.js';
import type { liveHistory } from '../../context/live-history.js';

// AI SDK 6 also forwards V2 provider warnings without normalizing them.
function unsupported({ type }: { type: string }) {
  return type === 'unsupported' || type === 'unsupported-setting' || type === 'unsupported-tool';
}

// Meter SDK calls before interpreting the output, including discarded drafts.
export function sdkInference(options: {
  ledger: ReturnType<typeof usageLedger>;
  generation: ReturnType<typeof turnGeneration>;
  live: ReturnType<typeof liveHistory>;
  limits: ReadonlyMap<string, number>;
  routine: LanguageModel;
  hasAttachments: boolean;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}) {
  const { ledger, generation, live, limits, signal } = options;
  const failed = (stage: 'generate' | 'compact', model: string) => (error: unknown) =>
    requestFailed(error, (usage) => ledger.add({ stage, model, ...usage }, signal?.aborted ? 'cancelled' : 'failed'));
  function record(
    stage: 'generate' | 'compact',
    model: LanguageModel,
    result: Awaited<ReturnType<typeof generateText>>,
  ) {
    const usage = aiSdkUsage(model, result);
    ledger.add({ stage, ...usage }, signal?.aborted ? 'cancelled' : undefined);
    return usage.tokens;
  }

  async function generate(
    model: LanguageModel,
    messages: ModelMessage[],
    instructions: string | undefined,
    selection: { tools: ToolSet; required: boolean },
  ) {
    const { tools: advertised, required } = selection;
    const modelId = typeof model === 'string' ? model : model.modelId;
    const replaySafe = Object.values(advertised).every(
      (tool) => tool.type === undefined || tool.type === 'function' || tool.type === 'dynamic',
    );
    return generation.run({ model: modelId, messages, system: instructions, replaySafe }, async () => {
      const result = await generateText({
        model,
        system: instructions,
        messages: messages.slice(),
        tools: advertised,
        ...(required && { toolChoice: 'required' as const }),
        abortSignal: signal,
        maxOutputTokens: options.maxOutputTokens,
        maxRetries: 0,
      }).catch(failed('generate', modelId));
      if ('reason' in result) {
        ledger.add(
          {
            stage: 'generate',
            failure: result.reason,
            tokens: result.tokens,
            ...(result.usageStatus && { usageStatus: result.usageStatus }),
            cost: result.cost,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            model: modelId,
          },
          signal?.aborted ? 'cancelled' : 'failed',
        );
        return result;
      }
      // Warning feature names are provider-defined. A text reviewer cannot
      // establish whether the generator actually saw the attachment.
      if (options.hasAttachments && result.warnings?.some(unsupported)) {
        const usage = aiSdkUsage(model, result);
        ledger.add({ stage: 'generate', ...usage }, signal?.aborted ? 'cancelled' : 'failed');
        return { status: 'unavailable' as const, tokens: usage.tokens };
      }
      const tokens = record('generate', model, result);
      return { ...(await fromAiSdkResult(result)), tokens };
    });
  }
  async function summarize(system: string, prompt: string) {
    const model = options.routine;
    if (
      !live.fit(
        [{ role: 'user', content: prompt }],
        limits.get(typeof model === 'string' ? model : model.modelId),
        system,
      )
    )
      return;
    const result = await generateText({
      model,
      system,
      prompt,
      maxOutputTokens: Math.min(1200, options.maxOutputTokens ?? Infinity),
      maxRetries: 0,
      abortSignal: signal,
    }).catch(failed('compact', typeof model === 'string' ? model : model.modelId));
    if ('reason' in result) {
      ledger.add(
        {
          stage: 'compact',
          model: typeof model === 'string' ? model : model.modelId,
          tokens: result.tokens,
          ...(result.usageStatus && { usageStatus: result.usageStatus }),
          cost: result.cost,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          failure: result.reason,
        },
        signal?.aborted ? 'cancelled' : 'failed',
      );
      return;
    }
    record('compact', model, result);
    return result.text;
  }
  return { generate, summarize };
}
