/** A model's requested operation and arguments, optionally accompanied by a provider-side result or error. */
export interface ToolCall {
  name: string;
  args: unknown;
  id?: string;
  /** Set when the provider rejected the arguments so the local handler never runs. */
  invalid?: boolean;
  /** Set when the provider already ran the tool so the local handler never repeats the call. */
  providerExecuted?: boolean;
  result?: unknown;
  error?: string;
}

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

/** A provider-independent tool schema with handlers to validate and execute a call. */
export interface ToolDefinition<Context, Reply> extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict: boolean;
  // Schema check run when the step's verdicts are fixed — a failing call is
  // recorded 'invalid' before any sibling executes.
  /** Validate the proposed call and optionally report invalid fields. */
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  /** Execute the validated call in the supplied context. */
  execute: (call: ToolCall, context: Context) => Promise<Reply | undefined>;
}

/** A tool's name, description and input schema for advertising it to a model without an execution handler. */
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

/** Private application services, call ID and optional cancellation and progress channels for one invocation. */
export interface ToolContext<C> {
  /** Private server services. Never included in a model prompt. */
  readonly context: C;
  /** Provider call ID, or a fresh ID for a local invocation. */
  readonly toolCallId: string;
  readonly abortSignal?: AbortSignal;
  /** Optional screen progress channel. Use only display-safe stage and detail values. */
  readonly progress?: (stage: string, detail?: string) => Promise<void>;
}

/** Tool context with the business idempotency key and expected revision when available. */
export interface ActionContext<C> extends ToolContext<C> {
  /** On confirmed writes, pass this key to the business API for idempotency. */
  readonly idempotencyKey?: string;
  readonly expectedVersion?: string;
}

/** Select the fields of a private action result that may be shared with the model. */
export type ActionProjection<T> = (result: T) => Record<string, unknown> | Promise<Record<string, unknown>>;
