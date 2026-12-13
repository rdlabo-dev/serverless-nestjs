import type { ReservedBudget, TokenAllowance } from '../usage/budget.js';
import { snapshot, type Conversation } from '../context/conversation.js';
import { InvalidAdmission } from '../usage/limits.js';
import { BudgetDenied } from '../transport/http.js';
import { responseFailure } from '../transport/errors.js';
import { threadText } from '../conversation/thread.js';
import { isRead, checkReads } from '../tools/reads.js';
import { toolEntries, type ToolOperation } from '../tools/registry.js';
import { modelOutput, type ReadTool } from '../tools/terminal.js';
import { checkNoRequest, type WithoutRequest } from './admission.js';
import type { Runtime } from './conversation.js';
import type { AssistantOptions } from './managed.js';
import type { bindOperation } from '../tools/define.js';
import { responseRunner, textPlan, resolveModels, type ResponsePlan, type TextPlan } from './response.js';
import type { StructuredPreset } from './structured.js';
import type { TextReply } from '../tools/replies.js';

type Operation = ToolOperation<object, false> | ReturnType<typeof bindOperation>;

export const sharedSettings = [
  'instructions',
  'threads',
  'storage',
  'budget',
  'rates',
  'compaction',
  'maxSteps',
  'modelHistory',
  'reasoningSignal',
  'maxTurnTokens',
  'modelInputBytes',
  'maxToolOutputBytes',
] as const;
const supported = new Set<string>(sharedSettings);

/** Direct Jev + Responses presets accept explicitly declared operations. */
export type DirectAssistantOptions = WithoutRequest &
  Pick<TextPlan, Exclude<(typeof sharedSettings)[number], 'budget'>> & {
    budget?: ReservedBudget | TokenAllowance;
    provider: StructuredPreset;
    models?: Partial<StructuredPreset['models']>;
    tools?: Record<string, Operation>;
    jev?: never;
    system?: never;
    context?: never;
    memory?: never;
    prepare?: never;
    presentation?: never;
    reply?: never;
  };

export function isDirect(options: AssistantOptions | DirectAssistantOptions): options is DirectAssistantOptions {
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
      throw new TypeError('Direct providers require an explicit ToolKind or defineTool');
    return definition;
  });
  const names = catalog.map((tool) => tool.name).sort();
  checkReads(catalog);
  const reads: ReadTool[] = [];
  const operations: ResponsePlan<TextReply>['tools'][number][] = [];
  for (const tool of catalog) {
    if (isRead(tool)) {
      reads.push(tool);
      continue;
    }
    const execute = tool.execute;
    const action = 'confirmation' in tool && tool.confirmation === true;
    const proposal = 'presentation' in tool && tool.presentation === true;
    if (!execute || (!action && !proposal)) throw new TypeError('Expected a declared action or proposal: ' + tool.name);
    // Writes end the turn. Never expose private handler results in HTTP or history.
    operations.push({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      strict: tool.strict,
      validate: tool.validate,
      async execute(call, context) {
        const result = await execute(call, {
          messages: [],
          abortSignal: context.abortSignal,
          experimental_context: context.experimental_context,
        });
        const output = await modelOutput(tool, result);
        if (!output || typeof output !== 'object' || !('status' in output)) return undefined;
        // Only the public outcome reaches the draft. The write cannot run
        // again even when review asks for a correction or generation fails.
        const status = output.status;
        const message = await context.answer(
          'Report only the supplied operation status and public fields. Never imply a change succeeded when it was only proposed or requires confirmation.',
          { operation: tool.name, output },
        );
        return { message: message ?? threadText({ status }) };
      },
    });
  }
  const { settings } = textPlan(
    { ...plan, provider, models: resolveModels(provider, models), tools: reads.length ? reads : undefined },
    operations,
  );

  const { run } = responseRunner(settings);
  return {
    catalog,
    names,
    async run(question, state, signal, thread) {
      signal?.throwIfAborted();
      if (thread?.limits?.maxOutputTokens !== undefined && provider.supportsMaxOutputTokens !== true)
        throw new InvalidAdmission('This provider does not support maxOutputTokens');
      let next = state;
      const memory = {
        async load() {
          return state;
        },
        async save(value: Conversation) {
          next = value;
        },
      };
      const { reply, usage, trace, budget, maxStepsReached, denied } = await run(question, signal, {
        ...thread,
        store: memory,
      });
      if (denied) throw new BudgetDenied(reply);
      const accounting = { usage, trace, budget, state: next ?? snapshot({ messages: [] }, 6) };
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
