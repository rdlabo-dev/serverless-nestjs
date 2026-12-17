import { modelUsage } from '../contract.js';
import { unsupported } from './media.js';
import { generateText, streamText, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import { aiSdkUsage, fromAiSdkResult } from './messages.js';
import { requestFailed } from '../failure.js';
import type { usageLedger } from '../../usage/accounting.js';
import type { turnGeneration } from '../../loop/generation.js';
import type { liveHistory } from '../../context/live-history.js';

// Meter SDK calls before interpreting the output, including discarded drafts.
export function sdkInference(options: {
  ledger: ReturnType<typeof usageLedger>;
  generation: ReturnType<typeof turnGeneration>;
  live: ReturnType<typeof liveHistory>;
  limits: ReadonlyMap<string, number>;
  routine: LanguageModel;
  hasAttachments: boolean;
  maxOutputTokens?: number;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}) {
  const { ledger, generation, live, limits, signal } = options;
  const failed = (stage: 'generate' | 'compact', model: string) => (error: unknown) => {
    const status = signal?.aborted ? 'cancelled' : 'failed';
    const result = requestFailed(error, usage => ledger.add({ stage, model, ...usage }, status));
    ledger.add({ stage, model, failure: result.reason, ...modelUsage(result) }, status);
    return result;
  };
  function record(
    stage: 'generate' | 'compact',
    model: LanguageModel,
    result: Pick<Awaited<ReturnType<typeof generateText>>, 'totalUsage' | 'providerMetadata'> & {
      usage?: { raw?: unknown };
    },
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
    const singleCall = typeof model !== 'string' &&
      (model.provider === 'openai.responses' || model.provider === 'openai.chat') &&
      replaySafe && Object.keys(advertised).length > 0 && (ledger.observation.maxParallelReads ?? 1) === 1;
    return generation.run({ model: modelId, messages, system: instructions, replaySafe }, async () => {
      if (options.onDelta && !required && (typeof model === 'string' || typeof model.doStream === 'function')) {
        const streamed = streamText({
          model,
          system: instructions,
          messages: messages.slice(),
          tools: advertised,
          ...(singleCall && { providerOptions: { openai: { parallelToolCalls: false } } }),
          abortSignal: signal,
          maxOutputTokens: options.maxOutputTokens,
          maxRetries: 0,
        });
        try {
          for await (const chunk of streamed.textStream) {
            if (chunk) options.onDelta(chunk);
          }
          const [totalUsage, usage, providerMetadata, warnings] = await Promise.all([
            streamed.totalUsage,
            streamed.usage,
            streamed.providerMetadata,
            streamed.warnings,
          ]);
          const result = { totalUsage, usage, providerMetadata };
          if (options.hasAttachments && warnings?.some(unsupported)) {
            const u = aiSdkUsage(model, result);
            ledger.add({ stage: 'generate', ...u }, signal?.aborted ? 'cancelled' : 'failed');
            return { status: 'unavailable' as const, tokens: u.tokens };
          }
          const tokens = record('generate', model, result);
          return { ...(await fromAiSdkResult(streamed)), tokens };
        } catch (error) {
          return failed('generate', modelId)(error);
        }
      }
      const result = await generateText({
        model,
        system: instructions,
        messages: messages.slice(),
        tools: advertised,
        ...(singleCall && { providerOptions: { openai: { parallelToolCalls: false } } }),
        ...(required && { toolChoice: 'required' as const }),
        abortSignal: signal,
        maxOutputTokens: options.maxOutputTokens,
        maxRetries: 0,
      }).catch(failed('generate', modelId));
      if ('reason' in result) return result;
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
    const modelId = typeof model === 'string' ? model : model.modelId;
    if (!live.fit([{ role: 'user', content: prompt }], limits.get(modelId), system)) return;
    const result = await generateText({
      model,
      system,
      prompt,
      maxOutputTokens: Math.min(1200, options.maxOutputTokens ?? Infinity),
      maxRetries: 0,
      abortSignal: signal,
    }).catch(failed('compact', modelId));
    if ('reason' in result) return;
    record('compact', model, result);
    return result.text;
  }
  return { generate, summarize };
}

// Each session step represents one provider attempt.
export async function inferOnce(input: {
  model: LanguageModel;
  system?: string;
  messages: ModelMessage[];
  tools: ToolSet;
  signal?: AbortSignal;
}) {
  const { model, system, messages, tools, signal } = input;
  return fromAiSdkResult(
    await generateText({
      model,
      messages,
      tools,
      maxRetries: 0,
      ...(system !== undefined && { system }),
      ...(signal !== undefined && { abortSignal: signal }),
    }),
  );
}
