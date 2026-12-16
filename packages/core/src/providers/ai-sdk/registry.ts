import type { Tool } from 'ai';
import type { AssistantTool, AssistantToolSpec } from '../../agent/model-session.js';
import { checkSdkOptions, checkBoundTool, type SdkOptions } from '../../tools/contract.js';
import { providerTool } from './tool.js';
import { checkReads } from '../../tools/reads.js';
import { toolEntries, tool as portable, type AgentOperation } from '../../tools/registry.js';

// Unmarked SDK definitions already have the SDK wire shape.
export const tool = ((options: object) => {
  if ('kind' in options) return portable(options as never);
  checkSdkOptions(options);
  return options;
}) as typeof portable &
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
    if (!value || typeof value !== 'object') throw new TypeError('Register operations with tool()');
    checkSdkOptions(value);
    if ('parameters' in value && !('inputSchema' in value)) {
      if ('tool' in entry) throw new TypeError('Expected a validated tool with a matching name: ' + name);
      catalog.push(value);
      continue;
    }
    const definition = value as Tool & SdkOptions;
    if (!providerTool(definition) && !('inputSchema' in value))
      throw new TypeError('Expected an AI SDK tool(): ' + name);
    // Hold one registration across turns, including approval policies on
    // inherited SDK properties. Never re-read a mutable retention wrapper.
    const { type, inputSchema, needsApproval, execute, ...options } = definition;
    const sdk = { ...options, type, inputSchema, needsApproval, execute } as Tool & SdkOptions;
    sdkTools[name] = 'tool' in entry ? { tool: sdk, retain: entry.retain, references: entry.references } : sdk;
  }
  checkReads(catalog);
  return { catalog, sdkTools, names: names.sort() };
}
