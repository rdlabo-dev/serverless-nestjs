import { z } from 'zod';
import type { Observation } from '../conversation/observation.js';
import type { RunResult } from './turn.js';
import type { InvocationLimits } from '../usage/invocation.js';
import type { ToolCall } from '../tools/call.js';
import { bind, required, type ToolOperation } from '../tools/registry.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { SchemaView } from '../tools/schema.js';

declare const eligible: unique symbol;
type Eligible = { readonly [eligible]: true };
export type ReadAgent<N extends string> = import('./contracts.js').Agent<object, N> & Eligible;
export const delegated = Symbol('agent delegation');
export type DelegatedTool = ToolOperation<object, false> & { readonly [delegated]: true };
type Invoke = (message: string, parent: Observation, signal: AbortSignal, limits?: InvocationLimits) => Promise<RunResult>;
export const children = new WeakMap<object, Invoke>();
export const dispatches = new WeakMap<ToolCall, { parent: Observation; signal: AbortSignal }>();

/** Expose a history-free, public, read-only agent to another agent. */
export function asTool(child: Eligible, options: { description: string }): DelegatedTool {
  const invoke = children.get(child);
  if (!invoke) throw new TypeError('Delegation requires a stateless agent with explicit public reads');
  const { description } = options;
  if (!description?.trim()) throw new TypeError('Describe the delegated task');
  return Object.freeze({
    [required]: undefined,
    [delegated]: true as const,
    [bind](name: string, io: SchemaView) {
      if (io !== 'model') throw new TypeError('Delegation requires a parent run');
      const { execute, ...definition } = defineTerminalTool(name, description,
        z.strictObject({ message: z.string().trim().min(1) }),
        async ({ message }, call: ToolCall) => {
          const current = dispatches.get(call);
          if (!current) throw new TypeError('Missing parent run');
          const { parent, signal } = current;
          signal.throwIfAborted();
          if (!parent.admitChild()) return;
          const result = await invoke(message, parent, signal, parent.limits);
          if (result.finishReason === 'completed') return { text: result.text };
          if (result.finishReason === 'budget_exceeded') parent.budgetStopped = true;
        }, undefined, io);
      return { ...definition, read: (call: ToolCall) => execute(call, call) };
    },
  });
}
