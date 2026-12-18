import { readSummaries } from '../../tools/read-summaries.js';
import { descriptionOf } from '../../tools/contract.js';
import type { ToolSet } from 'ai';
import type { AiAssistantOptions } from './model-session.js';
import type { AssistantTool } from '../../types/ai-sdk.js';
import type { Inference } from '../../types/provider.js';
import { restrictInference } from '../../loop/generation.js';
import type { decisions } from '../../loop/decisions.js';
import { isRead } from '../../tools/reads.js';

// Each turn owns its own selection. Review may narrow the offered catalog,
// but an action that has run can never be offered again through a repair.
export function managedTools(
  catalog: readonly AssistantTool[],
  progress: ReturnType<typeof decisions>['progress'],
  review: ReturnType<typeof decisions>['review'],
  requireApproval: boolean,
  maxParallelReads?: number,
) {
  const reads = catalog.filter(isRead);
  const readNames = reads.map(read => read.name);
  let advertised: ToolSet = {};
  const check: NonNullable<AiAssistantOptions<object>['review']> = async (proposal, messages) => {
    const call = 'calls' in proposal && proposal.calls.length === 1 ? proposal.calls[0] : undefined;
    const read = call && reads.find(t => t.name === call.name);
    return review(
      proposal,
      messages,
      undefined,
      call && advertised[call.name]?.description,
      read?.parameters,
      undefined,
      !call || read ? readSummaries(reads.filter(t => Object.hasOwn(advertised, t.name))) : undefined,
    );
  };
  return {
    review: check,
    offer(tools: ToolSet) {
      const selection = progress.selection;
      const names = selection.required ? [selection.required] : selection.reads ? readNames : [];
      advertised = selection.all
        ? tools
        : Object.fromEntries(
            names.filter(name => Object.hasOwn(tools, name) && tools[name]).map(name => [name, tools[name]!]),
          );
      const allowed = Object.keys(advertised);
      const visible = new Set(allowed);
      for (const tool of catalog) {
        const describe = descriptionOf(tool);
        if (!describe || !visible.has(tool.name)) continue;
        if (advertised === tools) advertised = { ...tools };
        advertised[tool.name] = {
          ...advertised[tool.name]!,
          description: describe(visible, requireApproval),
        };
      }
      const required = !selection.replies;
      return {
        tools: advertised,
        hasTool: allowed.length > 0,
        required,
        restrict(inference: Inference) {
          if (selection.all || (!required && inference.status === 'answer')) return inference;
          return restrictInference(progress.core, inference, allowed, maxParallelReads);
        },
      };
    },
  };
}
