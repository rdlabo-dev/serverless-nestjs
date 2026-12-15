import type { Tool } from 'ai';
import type { AssistantTool, AssistantToolSpec } from '../../agent/model-session.js';
import { checkSdkOptions, checkBoundTool, type SdkOptions } from '../../tools/contract.js';
import { checkReads } from '../../tools/reads.js';
import { toolEntries, tool as portable, type AgentOperation } from '../../tools/registry.js';

// Unmarked SDK definitions already have the SDK wire shape.
export const tool = portable as typeof portable &
  (<Input, Output>(options: Tool<Input, Output> & SdkOptions) => Tool<Input, Output>);

type SdkEntry = (Tool & SdkOptions) | AssistantToolSpec;
export type ManagedEntry<C extends object> = AgentOperation<C, false> | AssistantTool | SdkEntry;
export type AssistantTools = Record<string, ManagedEntry<object>>;

/** Resolve a single public registry once, before classification or billing. */
export function registerTools(tools: AssistantTools = {}) {
  const catalog: AssistantTool[] = [];
  const names: string[] = [];
  const sdkTools: Record<string, Tool | AssistantToolSpec> = Object.create(null);
  for (const { name, entry, operation } of toolEntries(tools)) {
    names.push(name);
    if ('tool' in entry) checkBoundTool(entry);
    if (operation) {
      catalog.push(operation);
      continue;
    }
    const value = 'tool' in entry ? entry.tool : entry;
    if (!value || typeof value !== 'object') throw new TypeError('Register operations with tool or defineTool');
    checkSdkOptions(value);
    if ('parameters' in value && !('inputSchema' in value)) {
      if ('tool' in entry) throw new TypeError('Expected a validated tool with a matching name: ' + name);
      catalog.push(value);
      continue;
    }
    if (!('inputSchema' in value) && Reflect.get(value, 'type') !== 'provider')
      throw new TypeError('Expected an AI SDK tool or defineTool: ' + name);
    sdkTools[name] = entry as SdkEntry;
  }
  checkReads(catalog);
  return { catalog, sdkTools, names: names.sort() };
}
