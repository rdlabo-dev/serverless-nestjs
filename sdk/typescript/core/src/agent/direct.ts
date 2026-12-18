import { jsonReplies, replyKind } from '../tools/replies.js';
import { sharedSettings } from './settings.js';
import type { ReservedBudget, TokenAllowance } from '../usage/budget.js';
import { snapshot } from '../context/conversation.js';

import { BudgetDenied } from '../transport/http.js';
import { responseFailure } from '../transport/errors.js';
import { toolEntries, type AgentOperation } from '../tools/registry.js';
import { checkNoRequest, type WithoutRequest } from './admission.js';
import type { Runtime } from '../types/runtime.js';
import type { bindOperation } from '../tools/define.js';
import { responseRunner, textPlan, resolveModels, type TextPlan } from './response.js';
import type { StructuredPreset } from './structured.js';

export type DirectEntry<C extends object> = AgentOperation<C> | ReturnType<typeof bindOperation>;

const supported = new Set<string>(sharedSettings);

/** Direct Jev + Responses presets accept explicitly declared operations. */
export type DirectAssistantOptions = WithoutRequest &
  Pick<TextPlan, Exclude<(typeof sharedSettings)[number], 'budget'>> & {
    budget?: ReservedBudget | TokenAllowance;
    provider: StructuredPreset;
    models?: Partial<StructuredPreset['models']>;
    tools?: Record<string, DirectEntry<object>>;
    jev?: never;
    system?: never;
    context?: never;
    memory?: never;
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
  checkNoRequest(options);
  if ('model' in options.provider) throw new TypeError('Choose one model provider or direct transport');
  const { tools, provider, models, ...plan } = options;
  for (const [key, value] of Object.entries(plan)) {
    if (value !== undefined && !supported.has(key)) throw new TypeError('Unsupported direct assistant option: ' + key);
  }
  const catalog = toolEntries(tools === undefined ? {} : tools).map(({ entry, operation }) => {
    const definition = operation ?? entry;
    if (!('parameters' in definition) || 'inputSchema' in definition)
      throw new TypeError('Direct providers require a portable tool with an explicit kind');
    return definition;
  });
  const names = catalog.map(tool => tool.name).sort();
  const { settings } = textPlan({ ...plan, provider, models: resolveModels(provider, models) }, catalog);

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
      } = await runWithState(question, state, signal, thread, true, thread?.output ? typedTools : undefined);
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
