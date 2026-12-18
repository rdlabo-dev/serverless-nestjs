import { jsonReplies, replyKind } from '../tools/replies.js';
import { snapshot } from '../context/conversation.js';

import { BudgetDenied } from '../transport/http.js';
import { responseFailure } from '../transport/errors.js';
import { toolEntries, type ToolOperation } from '../tools/registry.js';
import type { ModelFacts, Runtime } from '../types/runtime.js';
import { responseRunner, textPlan, resolveModels } from './response.js';
import type { Provider } from './structured.js';

type DirectAssistantOptions = ModelFacts & {
  provider: Provider;
  tools?: Record<string, ToolOperation<object>>;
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
  const catalog = toolEntries(tools === undefined ? {} : tools).map(({ name, operation }) => {
    if (!operation) throw new TypeError('Register direct model tools with tool(): ' + name);
    return operation;
  });
  const names = catalog.map(tool => tool.name).sort();
  const settings = textPlan({ ...plan, provider, models: resolveModels(provider) }, catalog);

  const { runWithState, supportsMaxOutputTokens } = responseRunner(settings);
  const typedTools = [...jsonReplies(), ...settings.tools.filter(tool => !replyKind(tool))];
  return {
    catalog,
    names,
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
        state: next ?? state ?? snapshot({ messages: [] }),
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
