import type { ToolCall } from './call.js';

// These policies must be bound by a builder before a handler can be dispatched.
export type BoundOptions = {
  needsApproval?: never;
  permissions?: never;
  kind?: never;
  paginate?: never;
  approve?: never;
  approval?: never;
  preview?: never;
  constraints?: never;
};

// A catalog tool defined from an object schema. The definition is provider-neutral:
// name, description, and parameters as JSON Schema; each protocol adapter
// serializes it onto its own wire shape. Structurally assignable to TurnTool.
export interface ToolDefinition<Context, Reply> extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict: boolean;
  // Schema check run when the step's verdicts are fixed — a failing call is
  // recorded 'invalid' before any sibling executes.
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  execute: (call: ToolCall, context: Context) => Promise<Reply | undefined>;
}

// A definition without a handler — declaration only, not executable.
export interface ToolDeclaration extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict: boolean;
  execute?: undefined;
}

// A read supplies model-visible evidence. It is never a terminal HTTP reply.
export interface ReadTool extends ToolDeclaration {
  validate: ToolDefinition<unknown, unknown>['validate'];
  read(call: ToolCall, context?: unknown): Promise<unknown>;
}

export interface ToolContext<C> {
  /** Private server services. Never included in a model prompt. */
  readonly context: C;
  /** Provider call ID, or a fresh ID for a local invocation. */
  readonly toolCallId: string;
  readonly abortSignal?: AbortSignal;
  /** Optional screen progress channel. Use only display-safe stage and detail values. */
  readonly progress?: (stage: string, detail?: string) => Promise<void>;
}

export interface ActionContext<C> extends ToolContext<C> {
  /** On confirmed writes, pass this key to the business API for idempotency. */
  readonly idempotencyKey?: string;
  readonly expectedVersion?: string;
}

export type ActionProjection<T> = (result: T) => Record<string, unknown> | Promise<Record<string, unknown>>;
