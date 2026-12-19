import type { ActionPolicy } from './preview.js';
import { checkKeys } from '../utils/options.js';
import { operationKeys, ToolKind } from './contract.js';
import type { SchemaView } from './schema.js';
import type { ToolInput, ArgumentsOf } from './input.js';
import type { ActionContext, ActionProjection, ToolContext } from '../types/tool.js';
import { defineAction, defineProposal, defineRead } from './terminal.js';

import { actionInput } from './preview.js';

export const previewRead = Symbol('preview read');

export { ToolKind } from './contract.js';
type Handle<S extends ToolInput, T, C> = (args: ArgumentsOf<S>, options: ToolContext<C>) => T | Promise<T>;
export type Operation<S extends ToolInput, T, C = unknown, Value = T> =
  | {
      kind: typeof ToolKind.Read;
      execute: Handle<S, T, C>;
      approval?: never;
      preview?: never;
      reconcile?: never;
      toModelOutput?: never;
      reply?: never;
    }
  | {
      kind: typeof ToolKind.Proposal;
      execute?: never;
      approval?: never;
      preview?: never;
      reconcile?: never;
      toModelOutput?: never;
      reply?: never;
    }
  | (ActionPolicy<ArgumentsOf<S>, C> & {
      kind: typeof ToolKind.Action;
      execute: (args: ArgumentsOf<S>, options: ActionContext<C>) => T | Promise<T>;
      reconcile?: import('./confirmation.js').Reconcile<C>;
      /** Public chat receipt after successful execution. */
      reply?: (result: Value) => string;
      toModelOutput?: ActionProjection<Value>;
    });

// Only reads may be selected directly by the classifier. Proposals never
// execute, and an action always passes through the confirmation boundary.
type Definition<S extends ToolInput, Name extends string> = {
  [previewRead]?: boolean;
  name: Name;
  description: string;
  inputSchema: S;
  outputSchema?: never;
  paginate?: never;
  needsApproval?: never;
};

export function bindOperation<S extends ToolInput, Name extends string, Result>(
  options: Definition<S, Name> & Operation<S, Result>,
  io: SchemaView = 'model',
) {
  const { name, description, inputSchema } = options;
  if (!name?.trim() || !description?.trim() || !inputSchema)
    throw new TypeError('Expected a tool with name, description and inputSchema');
  checkKeys(options, [...operationKeys, 'name'], 'operation');
  if ('reconcile' in options && (options.kind !== ToolKind.Action || typeof options.reconcile !== 'function'))
    throw new TypeError('Only actions accept a reconcile handler');
  if ('reply' in options && (options.kind !== ToolKind.Action || typeof options.reply !== 'function'))
    throw new TypeError('Expected an action reply formatter');
  if ('toModelOutput' in options && options.kind !== ToolKind.Action)
    throw new TypeError('Only actions accept toModelOutput');
  if (options.kind === ToolKind.Proposal) {
    if ('execute' in options) throw new TypeError('Proposals cannot run handlers');
    return defineProposal(name, description, inputSchema, io);
  }
  if (typeof options.execute !== 'function') throw new TypeError('A tool needs an execute handler');
  if (options.kind === ToolKind.Action) {
    if (!options.approval) throw new TypeError('Actions require approval');
    return defineAction(name, description, inputSchema, options, io);
  }
  if (options.kind !== ToolKind.Read) throw new TypeError('Use kind "action" for a tool that requires approval');
  return defineRead(
    name,
    description,
    inputSchema,
    options.execute,
    io,
    options[previewRead] ? actionInput : undefined,
  );
}
