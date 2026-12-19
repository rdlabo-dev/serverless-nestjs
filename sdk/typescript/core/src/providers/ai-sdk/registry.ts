import type { Tool, ToolSet } from 'ai';
import type { AssistantTool, AssistantToolSpec } from '../../types/ai-sdk.js';
import { checkKeys } from '../../utils/options.js';
import { checkReads, isRead } from '../../tools/reads.js';
import { toolEntries, type ToolOperation } from '../../tools/registry.js';

type HostedTool = Extract<Tool, { type: 'provider' }> & { needsApproval?: false };
export type ManagedEntry<C extends object> = ToolOperation<C> | HostedTool | AssistantToolSpec;
/** Tools accepted by the AI SDK adapter. */
export type AssistantTools = Record<string, ManagedEntry<object>>;

// A provider may execute before the app sees the call. Never drop an approval
// requirement or advertise a local handler through the SDK.
function hostedTool(name: string, definition: HostedTool) {
  const { type, needsApproval } = definition;
  if (type !== 'provider') throw new TypeError('Register application tools with tool(): ' + name);
  if (needsApproval !== undefined && needsApproval !== false)
    throw new TypeError('Provider tools requiring approval cannot be offered. Register an application action instead.');
  checkKeys(
    definition,
    [
      'type',
      'needsApproval',
      'execute',
      'onInputStart',
      'onInputDelta',
      'onInputAvailable',
      'id',
      'args',
      'description',
      'title',
      'providerOptions',
      'metadata',
      'inputSchema',
      'outputSchema',
      'inputExamples',
      'strict',
      'toModelOutput',
      'supportsDeferredResults',
    ],
    'provider tool',
  );
  const { execute, onInputStart, onInputDelta, onInputAvailable, needsApproval: _, ...options } = definition;
  return options;
}

/** Resolve a single public registry once, before classification or billing. */
export function registerTools(tools: AssistantTools = {}) {
  const catalog: AssistantTool[] = [];
  const hosted: ToolSet = Object.create(null);
  for (const { name, entry, operation } of toolEntries(tools)) {
    if (operation) {
      catalog.push(operation);
    } else if ('tool' in entry) {
      checkKeys(entry, ['tool', 'retain', 'references'], 'read');
      const { tool, retain, references } = entry;
      const [read] = toolEntries({ [name]: tool });
      if (!read?.operation || !isRead(read.operation))
        throw new TypeError('Retention requires a public read defined with tool(): ' + name);
      catalog.push({ ...read.operation, retain, references });
    } else {
      hosted[name] = hostedTool(name, entry as HostedTool);
    }
  }
  checkReads(catalog);
  return { catalog, hosted, names: Object.keys(tools).sort() };
}
