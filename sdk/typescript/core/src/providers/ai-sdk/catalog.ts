import { operationReceipt } from '../../tools/receipt.js';
import { isOperation } from '../../tools/terminal.js';
import { isRead, answerRead } from '../../tools/reads.js';
import type { ToolSet } from 'ai';
import { offerOnly } from './messages.js';
import type { Item, TurnTool } from '../../loop/turn.js';
import type { AssistantTool, ModelContext } from '../../agent/model-session.js';

// Pair each recorded call with its outcome — the retained projection of the
// result is what future inference sees; references are kept on the entry
// for the app only. Both survive pack/unpack.
export const recordedTools = (
  items: readonly Item[],
  projections: ReadonlyMap<string, Pick<AssistantTool, 'retain' | 'references'>>,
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

export function normalizeTools(tools: readonly AssistantTool[], hosted: ToolSet = {}) {
  const sdkTools: ToolSet = Object.assign(Object.create(null), hosted);
  const turnTools: TurnTool<ModelContext, string>[] = [];
  const projections = new Map<string, Pick<AssistantTool, 'retain' | 'references'>>();
  for (const definition of tools) {
    sdkTools[definition.name] = offerOnly(definition);
    if (definition.retain || definition.references) {
      projections.set(definition.name, { retain: definition.retain, references: definition.references });
    }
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
