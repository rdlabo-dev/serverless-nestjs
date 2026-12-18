import { descriptionOf, pairedDescription } from '../tools/contract.js';
import { operationReceipt } from '../tools/receipt.js';
import type { bindOperation } from '../tools/define.js';
import { recentWindow, type Conversation } from '../context/conversation.js';
import type { ThreadExecution } from '../types/runtime.js';
import { agentError } from '../transport/errors.js';
import { budgetExceeded } from '../usage/budget.js';
import { observations } from '../tools/reads.js';
import type { Fact, Observer } from '../tools/reads.js';
import { prepareDialogue } from '../conversation/store.js';
import { compactionThresholds } from '../context/compaction.js';
import { isOperation } from '../tools/terminal.js';
import type { ReadTool } from '../types/tool.js';
import { answerRead, checkReads, isRead, evidenceInstructions } from '../tools/reads.js';
import { isBuiltinReply, replyTools } from '../tools/replies.js';
import type { TextReply } from '../tools/replies.js';
import type { TurnAccounting } from '../types/result.js';
import { prepareStructured, structuredRuntime } from './structured.js';
import type { Tier } from '../types/provider.js';
import type { ConnectedPlan, StructuredProvider } from './structured.js';

type Context = Observer & { context?: object };

interface Outcome extends TurnAccounting {
  denied?: boolean;
  maxStepsReached?: boolean;
  reply: TextReply | Response;
}

type BoundPlan = Omit<
  ConnectedPlan<TextReply | Response, Context>,
  'context' | 'unavailable' | 'aborted' | 'exhausted'
>;
export type TextPlan = Pick<BoundPlan, 'provider' | 'models' | 'modelInputBytes' | 'rates' | 'modelHistory'>;

export function resolveModels(
  provider: StructuredProvider,
  overrides?: Partial<Record<Tier, string>>,
): Record<Tier, string> {
  const { routine, reasoning, advanced } = { ...provider.models, ...overrides };
  if (!routine?.trim() || !reasoning?.trim() || !advanced?.trim()) throw new TypeError('Missing structured models');
  return { routine, reasoning, advanced };
}

export function textPlan(plan: TextPlan, catalog: readonly ReturnType<typeof bindOperation>[]): BoundPlan {
  const { tools } = replyTools();
  checkReads(catalog);
  const reads: ReadTool[] = [];
  const operations: BoundPlan['tools'][number][] = [];
  for (const tool of catalog) {
    if (isRead(tool)) {
      reads.push(tool);
      continue;
    }
    const execute = tool.execute;
    if (!execute || !isOperation(tool)) throw new TypeError('Expected a declared action or proposal: ' + tool.name);
    // Writes end the turn. Never expose private handler results in HTTP or history.
    operations.push({
      ...('confirmation' in tool ? { confirmation: true } : { presentation: true }),
      name: tool.name,
      description: tool.description,
      ...(pairedDescription in tool && { [pairedDescription]: descriptionOf(tool) }),
      parameters: tool.parameters,
      strict: tool.strict,
      validate: tool.validate,
      async execute(call, context) {
        const result = await execute(call, {
          abortSignal: context.abortSignal,
          context: context.context,
        });
        const message = operationReceipt(result);
        return message ? { message } : undefined;
      },
    });
  }
  const lookups = reads.map(answerRead);
  return {
    ...plan,
    ...(reads.length && { instructions: evidenceInstructions, directReads: { tools: lookups } }),
    tools: [...tools, ...lookups, ...operations],
  };
}

export function responseRunner(plan: BoundPlan) {
  const compaction = compactionThresholds();
  const prepared = prepareStructured(plan);
  const count = recentWindow();

  async function runWithState(
    question: string,
    state: Conversation | undefined,
    signal?: AbortSignal,
    request: ThreadExecution = {},
    tools = plan.tools,
  ): Promise<{ result: Outcome; next?: Conversation }> {
    const { observation, context, allowance } = request;
    if (allowance && !('maxOutputTokens' in allowance))
      throw new TypeError('Response reservations require maxOutputTokens');
    const base = allowance ? { ...plan, budget: allowance } : plan;
    const allowed = request.activeNames;
    const directReads =
      allowed && base.directReads
        ? { tools: base.directReads.tools.filter(t => allowed.includes(t.name)) }
        : base.directReads;
    const active = {
      ...base,
      tools: allowed ? tools.filter(t => isBuiltinReply(t) || allowed.includes(t.name)) : tools,
      directReads,
      invocationLimits: request.limits,
      outputContract: request.output,
      instructions:
        [[request.instructions, base.instructions].filter(Boolean).join(' '), request.output?.instructions]
          .filter(Boolean)
          .join('\n') || undefined,
    };
    const { next, ...history } = prepareDialogue(state, question, count, compaction);
    const facts: Fact[] = [...(observation?.journal?.restored ?? [])];
    const result = await structuredRuntime<TextReply | Response, Context>(
      {
        ...active,
        ...history,
        context: { [observations]: facts, context },
        aborted: () => agentError('cancelled'),
        exhausted: reason => (reason === 'budget' ? budgetExceeded() : agentError('exhausted')),
        unavailable: () => agentError('unavailable'),
      },
      prepared,
    ).ask(question, signal, observation);
    const { reply, usage, checkpoint } = result;
    if (!(reply instanceof Response) && !signal?.aborted && usage.calls.length > 0 && !usage.budgetStopped) {
      return { result, next: next(reply.message, checkpoint, facts) };
    }
    return { result };
  }
  return {
    runWithState,
    recentCount: count,
    supportsMaxOutputTokens: !!prepared.limitedModels || plan.provider.supportsMaxOutputTokens === true,
  };
}
