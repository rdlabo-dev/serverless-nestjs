import type { ToolSet } from 'ai';
import type { AssistantTool, AiAssistantOptions } from './model-session.js';
import type { Inference } from '../loop/turn.js';
import { restrictInference } from '../loop/generation.js';
import type { decisions } from '../loop/decisions.js';
import { isRead } from '../tools/reads.js';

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
  let advertised: ToolSet = {};
  let committed = false;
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
        if (!progress.seal()) return undefined;
        const outcome = await execute(call, ctx);
        committed = !!outcome && typeof outcome === 'object' && 'status' in outcome && outcome.status === 'completed';
        return outcome;
      },
    };
  }
  const tools = catalog.map(bindTool);

  const check: NonNullable<AiAssistantOptions<object>['review']> = async (proposal, messages) => {
    const call = 'calls' in proposal && proposal.calls.length === 1 ? proposal.calls[0] : undefined;
    if (!call) return review(proposal, messages);
    return review(proposal, messages, undefined, advertised[call.name]?.description, readNames.includes(call.name));
  };
  return {
    tools,
    review: check,
    get committed() {
      return committed;
    },
    onTool(name: string) {
      // A repaired raw SDK call has no read-result observer.
      if (typeof progress.scope !== 'object') return;
      const tool = catalog.find(candidate => candidate.name === name);
      if (!tool || (!isRead(tool) && !('confirmation' in tool && tool.confirmation))) progress.seal();
    },
    offer(tools: ToolSet) {
      const scope = progress.scope;
      const names = typeof scope === 'object' ? [scope.required] : scope === 'answer' ? [] : readNames;
      advertised = scope === 'all' ? tools : Object.fromEntries(
        names.filter(name => Object.hasOwn(tools, name) && tools[name]).map(name => [name, tools[name]!]),
      );
      const allowed = Object.keys(advertised);
      const required = progress.requiresTool;
      return {
        tools: advertised,
        hasTool: allowed.length > 0,
        required,
        restrict(inference: Inference) {
          if (scope === 'all' || (!required && inference.status === 'answer')) return inference;
          return restrictInference(inference, allowed, maxParallelReads);
        },
      };
    },
  };
}
