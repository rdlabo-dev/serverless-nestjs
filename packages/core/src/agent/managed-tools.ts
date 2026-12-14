import type { ToolSet } from 'ai';
import type { AssistantTool, AiAssistantOptions } from './model-session.js';
import type { Inference } from '../loop/turn.js';
import { restrictInference } from '../loop/generation.js';
import type { decisions } from '../loop/decisions.js';
import { isRead } from '../tools/reads.js';

function hasNextPage(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if ('nextCursor' in value) return typeof value.nextCursor === 'string' && value.nextCursor.length > 0;
  return 'nextOffset' in value && typeof value.nextOffset === 'number' &&
    Number.isSafeInteger(value.nextOffset) && value.nextOffset > 0;
}

// Each turn owns its own selection. Review may narrow the offered catalog,
// but an action that has run can never be offered again through a repair.
export function managedTools(
  catalog: readonly AssistantTool[],
  progress: ReturnType<typeof decisions>['progress'],
  review: ReturnType<typeof decisions>['review'],
  maxParallelReads?: number,
) {
  const reads = catalog.filter(isRead);
  const readNames = reads.map((read) => read.name);
  // Undefined keeps the initial catalog. An empty selection permits only prose.
  let offered: readonly string[] | undefined;
  let optional = false;
  let advertised: ToolSet = {};
  const actions = new Set<string>();
  function bindTool(tool: AssistantTool): AssistantTool {
    if (isRead(tool)) {
      return {
        ...tool,
        async validate(call) {
          return (await tool.validate?.(call)) !== false && !progress.completed(call);
        },
        execute: tool.read.bind(tool),
      };
    }
    if (!('confirmation' in tool) || !tool.confirmation || !tool.execute) return tool;
    const execute = tool.execute.bind(tool);
    return {
      ...tool,
      async execute(call, ctx) {
        if (actions.has(tool.name)) return undefined;
        actions.add(tool.name);
        const result = await execute(call, ctx);
        offered = [];
        return result;
      },
    };
  }
  const tools = catalog.map(bindTool);

  const check: NonNullable<AiAssistantOptions<object>['review']> = async (proposal, messages) => {
    const call = 'calls' in proposal && proposal.calls.length === 1 ? proposal.calls[0] : undefined;
    const accepted = await review(proposal, messages, undefined, call ? advertised[call.name]?.description : undefined);
    const repair = progress.repair;
    const scope = progress.repairScope(() => (actions.size ? [] : readNames));
    if (scope) {
      optional = false;
      offered = 'tools' in scope ? scope.tools : [scope.required];
    }
    if (repair?.reason === 'retry' && offered?.length && 'calls' in proposal) offered = readNames;

    return accepted;
  };
  return {
    tools,
    review: check,
    observed(call: import('../loop/turn.js').ToolCall, value: unknown) {
      progress.observed(call);
      if (!offered) return;
      // A selected read may need another page. Never force it or reopen writes.
      optional = hasNextPage(value);
      offered = optional ? [call.name] : [];
    },
    retryRead: () => progress.repair?.target === 'reads' && !!offered?.length,
    select(name?: string) {
      if (name && name !== 'other') offered = [name];
    },
    onTool(name: string) {
      if (offered && !readNames.includes(name)) offered = [];
    },
    redirect() {
      if (!actions.size) offered = undefined;
    },
    offer(tools: ToolSet) {
      // Only require and accept calls available on this pass, including answer-only retries.
      offered = offered?.filter((name) => Object.hasOwn(tools, name) && tools[name] !== undefined);
      advertised = offered ? Object.fromEntries(offered.map((name) => [name, tools[name]!])) : tools;

      return { tools: advertised, required: !optional && !!offered?.length };
    },
    restrict(inference: Inference): Inference {
      if (!offered || ((optional || !offered.length) && inference.status === 'answer')) return inference;
      return restrictInference(inference, offered, maxParallelReads);
    },
  };
}
