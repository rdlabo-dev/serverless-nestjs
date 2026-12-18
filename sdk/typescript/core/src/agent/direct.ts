import { jsonReplies, replyKind } from '../tools/replies.js';
import { snapshot } from '../context/conversation.js';

import { BudgetDenied } from '../transport/http.js';
import { responseFailure } from '../transport/errors.js';
import { toolEntries, type ToolOperation } from '../tools/registry.js';
import type { Runtime } from '../types/runtime.js';
import type { bindOperation } from '../tools/define.js';
import { responseRunner, textPlan, resolveModels, type TextPlan } from './response.js';
import type { StructuredPreset } from './structured.js';

export type DirectEntry<C extends object> = ToolOperation<C> | ReturnType<typeof bindOperation>;

export type ModelFacts = Pick<TextPlan, 'rates' | 'modelInputBytes' | 'modelHistory'>;
type DirectAssistantOptions = ModelFacts & {
  provider: StructuredPreset;
  tools?: Record<string, DirectEntry<object>>;
};

export function isDirect(options: { provider?: unknown }): options is DirectAssistantOptions {
  const provider = options.provider;
  return (
    !!provider &&
    (typeof provider === 'function' || (typeof provider === 'object' && 'transport' in provider)) &&
    'models' in provider
  );
}

export function directAssistant(options: DirectAssistantOptions): Runtime {
  if ('model' in options.provider) throw new TypeError('Choose one model provider or direct transport');
  const { tools, provider, ...plan } = options;
  const catalog = toolEntries(tools === undefined ? {} : tools).map(({ entry, operation }) => {
    const definition = operation ?? entry;
    if (!('parameters' in definition) || 'inputSchema' in definition)
      throw new TypeError('Direct providers require a portable tool with an explicit kind');
    return definition;
  });
  const names = catalog.map(tool => tool.name).sort();
  const settings = textPlan({ ...plan, provider, models: resolveModels(provider) }, catalog);

  const { runWithState, recentCount, supportsMaxOutputTokens } = responseRunner(settings);
  const typedTools = [...jsonReplies(), ...settings.tools.filter(tool => !replyKind(tool))];
  return {
    catalog,
    names,
    recentCount,
    supportsMaxOutputTokens,
    async run(question, state, signal, thread) {
      signal?.throwIfAborted();

      const {
        result: { reply, usage, trace, budget, maxStepsReached, denied },
        next,
      } = await runWithState(question, state, signal, thread, thread?.output ? typedTools : undefined);
      if (denied) throw new BudgetDenied(reply);
      const accounting = {
        usage,
        trace,
        budget,
        state: next ?? state ?? snapshot({ messages: [] }, recentCount),
      };
      if (reply instanceof Response) {
        const failure = responseFailure(reply);
        if (!failure) throw new TypeError('Unexpected provider response');
        return { ...accounting, ...failure, maxStepsReached };
      }
      if (usage.budgetStopped)
        return { ...accounting, errorCode: 'budget_exceeded', reply: 'The turn reached its token budget.' };
      return { ...accounting, reply: reply.message };
    },
  };
}
