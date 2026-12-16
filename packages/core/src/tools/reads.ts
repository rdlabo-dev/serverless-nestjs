import prompts from '../loop/prompts.js';
import { checkBoundTool } from './contract.js';
import type { ReadTool } from './terminal.js';
import { ReplyTool } from './replies.js';

export const completedRead = Symbol('completed read');
export const lookup = Symbol('authorized lookup');
export const observations = Symbol('observations');
export type Fact = { name: string; args: unknown; result: unknown };
export type Observer = { [observations]?: Fact[] };

export function isRead(tool: { name: string }): tool is ReadTool {
  return 'read' in tool && typeof tool.read === 'function';
}

export function checkReads(tools: readonly { name: string }[]) {
  const names = new Set<string>([...Object.values(ReplyTool), 'other']);
  for (const tool of tools) {
    checkBoundTool(tool);
    const { name } = tool;
    if (!name.trim() || names.has(name)) throw new TypeError('Duplicate or reserved tool name: ' + name);
    names.add(name);
  }
}

export const evidenceInstructions = prompts.evidence;

export function answerRead(
  tool: ReadTool,
): Omit<ReadTool, 'read' | 'execute'> & { [lookup]: true; execute: ReadTool['read'] } {
  const { read, ...definition } = tool;
  return { ...definition, [lookup]: true, execute: read };
}
