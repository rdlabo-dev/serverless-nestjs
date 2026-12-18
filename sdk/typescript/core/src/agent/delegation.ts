import { messageInput } from '../tools/message-input.js';
import type { Observation } from '../conversation/observation.js';
import type { RunResult } from './result.js';
import type { InvocationLimits } from '../usage/invocation.js';
import type { ToolCall } from '../tools/call.js';
import { toolOutcomes } from '../tools/outcomes.js';
import { Pause, delegatedActions, resumable, reconcilers } from '../tools/confirmation.js';
import { delegated, bind, type AgentOperation } from '../tools/registry.js';
import { required, requirements } from '../tools/access.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { SchemaView } from '../tools/schema.js';

declare const eligible: unique symbol;
type Eligible<A extends string = never> = { readonly [eligible]: [A] extends [never] ? true : A };
export type ActionAgent<N extends string> = import('./contracts.js').Agent<object, N> & Eligible<N>;
export type DelegatedAction<N extends string, P extends boolean> = AgentOperation<object, P> & {
  readonly [delegated]: { action: N };
};
export type ReadAgent<N extends string> = import('./contracts.js').Agent<object, N> & Eligible;
export { delegated };
export type DelegatedTool = AgentOperation<object, false> & { readonly [delegated]: true };
type Invoke = (
  message: string,
  parent: Observation,
  signal: AbortSignal,
  limits?: InvocationLimits,
) => Promise<RunResult>;
export const children = new WeakMap<object, { invoke: Invoke; action?: { name: string } }>();
export const dispatches = new WeakMap<ToolCall, { parent: Observation; signal: AbortSignal }>();

/** Expose a history-free, public, read-only agent to another agent. */
export function asTool(child: Eligible, options: { description: string }): DelegatedTool;
export function asTool<N extends string>(
  child: Eligible<N>,
  options: {
    action: NoInfer<N>;
    description: string;
    permissions: readonly string[];
  },
): DelegatedAction<N, true>;
export function asTool<N extends string>(
  child: Eligible<N>,
  options: {
    action: NoInfer<N>;
    description: string;
    permissions?: never;
  },
): DelegatedAction<N, false>;
export function asTool(
  child: object,
  options: { description: string; action?: string; permissions?: readonly string[] },
): unknown {
  const delegate = children.get(child);
  if (!delegate || delegate.action?.name !== options.action)
    throw new TypeError('Expected a stateless agent with public reads or one named action');
  const { invoke, action } = delegate;
  if (!action && options.permissions !== undefined) throw new TypeError('Expected public reads');
  const { description } = options;
  if (!description?.trim()) throw new TypeError('Describe the delegated task');
  return Object.freeze({
    [required]: options.permissions === undefined ? undefined : requirements(options.permissions),
    [delegated]: action ? Object.freeze({ action: action.name }) : true,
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
        confirmation: true,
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
