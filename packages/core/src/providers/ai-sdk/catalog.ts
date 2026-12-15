import { operationReceipt } from '../../tools/receipt.js';
import { isOperation } from '../../tools/terminal.js';
import { checkSdkOptions, checkBoundTool } from '../../tools/contract.js';
import { isRead, answerRead } from '../../tools/reads.js';
import { tool, type Tool, type ToolSet } from 'ai';
import { fromAiSdkTool } from './tool.js';
import { toAiSdkTools } from './messages.js';
import type { Item, TurnTool } from '../../loop/turn.js';
import type { AiAssistantOptions, AssistantToolSpec, ModelContext } from '../../agent/model-session.js';

// Pair each recorded call with its outcome — the retained projection of the
// result is what future inference sees; references are kept on the entry
// for the app only. Both survive pack/unpack.
export const recordedTools = (
  items: readonly Item[],
  projections: ReadonlyMap<string, Pick<AssistantToolSpec, 'retain' | 'references'>>,
) => {
  const tools: { name: string; args: unknown; result?: unknown; error?: string }[] = [];
  const references: { name: string; value: unknown }[] = [];
  // runTurn records each outcome immediately after its call. A projection
  // may deliberately omit a result, so its value cannot signal pairing.
  for (const [index, item] of items.entries()) {
    if (item.kind === 'call') {
      tools.push({ name: item.name, args: item.args });
    } else if (item.kind === 'output') {
      const previous = items[index - 1];
      const call = tools.at(-1);
      if (!call || previous?.kind !== 'call' || previous.name !== item.name || previous.id !== item.callId) continue;
      if (item.result === undefined) {
        call.error = item.error;
        continue;
      }
      const project = projections.get(item.name);
      call.result = project?.retain ? project.retain(item.result) : item.result;
      // An omitted projection must not leave an unpaired call in history.
      if (call.result === undefined) tools.pop();
      if (project?.references) {
        references.push({ name: item.name, value: project.references(item.result) });
      }
    }
  }
  return {
    ...(tools.length > 0 && { tools }),
    ...(references.length > 0 && { references }),
  };
};

type Catalog = AiAssistantOptions<object>['tools'];

// Reject unsupported builders before the first send, including inside retention wrappers.
export function checkCatalog(tools: Catalog) {
  if (tools === undefined) return;
  if (Array.isArray(tools)) {
    for (const entry of tools) {
      checkBoundTool(entry);
      if (!entry.name || !entry.parameters || 'inputSchema' in entry || (isRead(entry) && entry.execute))
        throw new TypeError('Expected a named tool definition');
    }
    return;
  }
  for (const [name, entry] of Object.entries(tools)) {
    if (!name.trim() || name === '__proto__') throw new TypeError('Invalid tool name: ' + name);
    if ('tool' in entry) checkBoundTool(entry);
    const sdk = 'tool' in entry ? entry.tool : entry;
    checkSdkOptions(sdk);
    if (!('inputSchema' in sdk) && sdk.type !== 'provider' && sdk.type !== 'provider-defined')
      throw new TypeError('Use AI SDK tools in a map or pass named definitions in an array');
  }
}

export async function normalizeTools(tools: Catalog): Promise<{
  sdkTools: ToolSet;
  turnTools: TurnTool<ModelContext, string>[];
  projections: Map<string, Pick<AssistantToolSpec, 'retain' | 'references'>>;
}> {
  const sdkTools: ToolSet = {};
  const turnTools: TurnTool<ModelContext, string>[] = [];
  const projections = new Map<string, Pick<AssistantToolSpec, 'retain' | 'references'>>();
  if (tools === undefined) {
    return { sdkTools, turnTools, projections };
  }
  if (!Array.isArray(tools)) {
    for (const [name, spec] of Object.entries(tools)) {
      const wrapped = 'tool' in spec ? spec : undefined;
      const definition = wrapped ? wrapped.tool : spec;
      if (wrapped?.retain || wrapped?.references) {
        projections.set(name, { retain: wrapped.retain, references: wrapped.references });
      }
      // Provider-defined tools (web search etc.) keep their provider wiring.
      if (definition.type === 'provider' || definition.type === 'provider-defined') {
        sdkTools[name] = definition;
        continue;
      }
      sdkTools[name] = offerOnly(definition);
      if (definition.execute && !definition.needsApproval) {
        turnTools.push(await fromAiSdkTool(name, definition));
      }
    }
    return { sdkTools, turnTools, projections };
  }
  Object.assign(sdkTools, toAiSdkTools(tools));
  for (const definition of tools) {
    if (definition.retain || definition.references) {
      projections.set(definition.name, { retain: definition.retain, references: definition.references });
    }
    // Managed sessions already bound the read to a progress-aware executor.
    if (definition.execute) {
      const bound = definition as TurnTool<ModelContext, string>;
      if (isOperation(definition)) {
        turnTools.push({
          ...bound,
          terminal: true,
          async execute(call, context) {
            return operationReceipt(await bound.execute(call, context));
          },
        });
      } else turnTools.push(bound);
    } else if (isRead(definition)) {
      turnTools.push(answerRead(definition));
    }
  }
  return { sdkTools, turnTools, projections };
}

// An emit-only replica of an SDK tool: the model may propose calls while
// execution stays with the loop.
const offerOnly = (definition: { description?: string; inputSchema: Tool['inputSchema']; strict?: boolean }) =>
  tool({
    description: definition.description,
    inputSchema: definition.inputSchema,
    ...(definition.strict !== undefined && { strict: definition.strict }),
  });
