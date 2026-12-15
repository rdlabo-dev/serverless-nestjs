import type { Confirmation } from './confirmation.js';
import { checkNoPermissions } from './contract.js';
import type { SchemaView } from './schema.js';
import type { ToolInput, ArgumentsOf } from './input.js';
import { type ActionProjection, type ToolContext, defineAction, defineProposal, defineRead } from './terminal.js';

export const ToolKind = Object.freeze({
  Read: 'read',
  Action: 'action',
  Proposal: 'proposal',
} as const);
export type ToolKind = (typeof ToolKind)[keyof typeof ToolKind];

type Handle<S extends ToolInput, T, C> = (args: ArgumentsOf<S>, options: ToolContext<C>) => T | Promise<T>;
export type Operation<S extends ToolInput, T, C = unknown> =
  | { kind?: typeof ToolKind.Read; execute: Handle<S, T, C>; approve?: never; reconcile?: never; toModelOutput?: never; reply?: never }
  | { kind: typeof ToolKind.Proposal; execute?: never; approve?: never; reconcile?: never; toModelOutput?: never; reply?: never }
  | {
      kind: typeof ToolKind.Action;
      approve: Handle<S, boolean | Confirmation, C>;
      execute: Handle<S, T, C>;
      reconcile?: import('./confirmation.js').Reconcile<C>;
      /** Public chat receipt after successful execution. */
      reply?: (result: T) => string;
      toModelOutput?: ActionProjection<T>;
    };

// Never silently discard policies when an SDK tool is spread into a catalog.
function checkToolOptions(options: object) {
  checkNoPermissions(options);
  if ('outputSchema' in options) throw new TypeError('Use a portable tool for outputSchema');
  if ('paginate' in options) throw new TypeError('Use a portable read for pagination');
  if ('needsApproval' in options)
    throw new TypeError('Pass AI SDK tools through the tools map or use kind "action" with approve');
  if ('constraints' in options)
    throw new TypeError('Use defineTerminalTool from @agent-inside/core/structured for guarded terminal tools');
}

// Only reads may be selected directly by the classifier. Proposals never
// execute, and an action always passes through the confirmation boundary.
type Definition<S extends ToolInput, Name extends string> = {
  name: Name;
  description: string;
  inputSchema: S;
  permissions?: never;
  outputSchema?: never;
  paginate?: never;
  needsApproval?: never;
  constraints?: never;
};

export function defineTool<S extends ToolInput, Name extends string, Result>(
  options: Definition<S, Name> & Extract<Operation<S, Result>, { kind?: typeof ToolKind.Read }>,
): ReturnType<typeof defineRead<S, Name, Result>>;
export function defineTool<S extends ToolInput, Name extends string, Result>(
  options: Definition<S, Name> & Extract<Operation<S, Result>, { kind: typeof ToolKind.Action }>,
): ReturnType<typeof defineAction<S, Name, Result>>;
export function defineTool<S extends ToolInput, Name extends string>(
  options: Definition<S, Name> & Extract<Operation<S, never>, { kind: typeof ToolKind.Proposal }>,
): ReturnType<typeof defineProposal<S, Name>>;
export function defineTool<S extends ToolInput, Name extends string, Result>(
  options: Definition<S, Name> & Operation<S, Result>,
) {
  return bindOperation(options);
}

export function bindOperation<S extends ToolInput, Name extends string, Result>(
  options: Definition<S, Name> & Operation<S, Result>,
  io: SchemaView = 'model',
) {
  const { name, description, inputSchema } = options;
  if (!name?.trim() || !description?.trim() || !inputSchema)
    throw new TypeError('Expected a tool with name, description and inputSchema');
  checkToolOptions(options);
  if ('reconcile' in options && (options.kind !== ToolKind.Action || typeof options.reconcile !== 'function'))
    throw new TypeError('Only actions accept a reconcile handler');
  if ('reply' in options && (options.kind !== ToolKind.Action || typeof options.reply !== 'function'))
    throw new TypeError('Expected an action reply formatter');
  if ('toModelOutput' in options && options.kind !== ToolKind.Action)
    throw new TypeError('Only actions accept toModelOutput');
  if (options.kind === ToolKind.Proposal) {
    if ('execute' in options || 'approve' in options) throw new TypeError('Proposals cannot run handlers');
    return defineProposal(name, description, inputSchema, io);
  }
  if (typeof options.execute !== 'function') throw new TypeError('A tool needs an execute handler');
  if (options.kind === ToolKind.Action) {
    if (typeof options.approve !== 'function') throw new TypeError('Actions require approval');
    return defineAction(name, description, inputSchema, options, io);
  }
  if ((options.kind !== undefined && options.kind !== ToolKind.Read) || 'approve' in options)
    throw new TypeError('Use kind "action" for a tool that requires approval');
  return defineRead(name, description, inputSchema, options.execute, io);
}
