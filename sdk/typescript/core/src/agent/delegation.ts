import { messageInput } from '../tools/message-input.js';
import { dispatches, type Observation } from '../conversation/observation.js';
import type { RunResult } from '../types/result.js';
import type { InvocationLimits } from '../usage/invocation.js';
import type { ToolCall } from '../types/tool.js';
import { toolOutcomes } from '../tools/outcomes.js';
import { Pause, delegatedActions, resumable, reconcilers } from '../tools/confirmation.js';
import { delegated, bind, type AgentOperation } from '../tools/registry.js';
import { availability } from '../tools/access.js';
import { checkNoPermissions, type Availability } from '../tools/contract.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { SchemaView } from '../tools/schema.js';

declare const eligible: unique symbol;
type Eligible<A extends string = never> = { readonly [eligible]: [A] extends [never] ? true : A };
export type ActionAgent<N extends string> = import('../types/agent.js').Agent<object, N> & Eligible<N>;
export type DelegatedAction<N extends string, C extends object> = AgentOperation<C> & {
  readonly [delegated]: { action: N };
};
export type ReadAgent<N extends string> = import('../types/agent.js').Agent<object, N> & Eligible;
export { delegated };
export type DelegatedTool<C extends object = object> = AgentOperation<C> & { readonly [delegated]: true };
type Invoke = (
  message: string,
  parent: Observation,
  signal: AbortSignal,
  limits?: InvocationLimits,
) => Promise<RunResult>;
export const children = new WeakMap<object, { invoke: Invoke; action?: { name: string } }>();

/** Expose a history-free, public, read-only agent to another agent. */
export function asTool<C extends object = object>(
  child: Eligible,
  options: { description: string; enabled?: Availability<C> },
): DelegatedTool<C>;
export function asTool<N extends string, C extends object = object>(
  child: Eligible<N>,
  options: { action: NoInfer<N>; description: string; enabled?: Availability<C> },
): DelegatedAction<N, C>;
export function asTool(
  child: object,
  options: { description: string; action?: string; enabled?: Availability<never> },
): AgentOperation<never> {
  checkNoPermissions(options);
  const delegate = children.get(child);
  if (!delegate || delegate.action?.name !== options.action)
    throw new TypeError('Expected a stateless agent with public reads or one named action');
  const { invoke, action } = delegate;
  if (options.enabled !== undefined && typeof options.enabled !== 'boolean' && typeof options.enabled !== 'function')
    throw new TypeError('Invalid enabled');
  const { description } = options;
  if (!description?.trim()) throw new TypeError('Describe the delegated task');
  return Object.freeze({
    [availability]: options.enabled,
    [delegated]: action ? Object.freeze({ action: action.name }) : (true as const),
    [bind](name: string, io: SchemaView) {
      if (io !== 'model') throw new TypeError('Delegation requires a parent run');
      if (action && name !== action.name) throw new TypeError('Use the child action name');
      const { execute, ...definition } = defineTerminalTool(
        name,
        description,
        messageInput('task'),
        async ({ message }, call: ToolCall) => {
          const current = dispatches.get(call);
          if (!current) throw new TypeError('Missing parent run');
          const { parent, signal } = current;
          signal.throwIfAborted();
          if (!parent.admitChild()) return;
          const result = await invoke(message, parent, signal, parent.limits);
          if (!action && result.finishReason === 'completed') return { text: result.text };
          const reason = result.finishReason;
          if (reason === 'budget_exceeded') parent.budgetStopped = true;
          // The parent can observe the stop reason without exposing a child's error to the model.
          if (reason === 'budget_exceeded' || reason === 'max_steps' || reason === 'cancelled')
            toolOutcomes.get(call)?.end(reason);
          else if (reason === 'error') toolOutcomes.get(call)?.end('failed');
        },
        undefined,
        io,
      );
      const dispatch = (call: ToolCall) => execute(call, call);
      if (!action) return { ...definition, read: dispatch };

      // Only the parent owns the pending command and claim. Resume never runs the child model.
      const operation = {
        ...definition,
        confirmation: true as const,
        async execute(call: ToolCall): Promise<undefined> {
          try {
            await dispatch(call);
            if (dispatches.get(call)?.parent.budgetStopped) return;
          } catch (error) {
            if (error instanceof Pause) toolOutcomes.get(call)?.end('confirmation_required');
            throw error;
          }
          // Only a Pause is a valid outcome. A child answer is no evidence of a write.
          throw new Error('Missing delegated confirmation');
        },
      };
      delegatedActions.add(operation);
      const resume = resumable.get(action)!;
      resumable.set(operation, (command, { abortSignal, toolCallId }, claim, start, matches) =>
        resume(command, { context: undefined, abortSignal, toolCallId }, claim, start, matches),
      );
      const reconcile = reconcilers.get(action);
      if (reconcile)
        reconcilers.set(operation, ({ abortSignal, idempotencyKey }) =>
          reconcile({ context: undefined, abortSignal, idempotencyKey }),
        );
      return operation;
    },
  });
}
