import type { Inference } from './provider.js';
import type { BoundOptions, ToolCall } from './tool.js';

// The turn-local trajectory: every emitted call and its outcome, in order.
// The runtime appends to it; whether the model sees these entries on the next
// step is decided by the app's query renderer. Protocol adapters can render
// them back onto the wire (see toModelMessages). An output's `error` is one
// of 'invalid' (rejected by the dispatch policy or the provider's schema
// check), 'not_offered', 'provider_executed' (provider ran it but no output
// was captured), 'skipped' (a terminal result or cancellation ended the turn first),
// 'rejected' (execute returned undefined), 'aborted', or a provider-captured
// error description.
export type Item =
  | ({ kind: 'call' } & ToolCall & { step?: number })
  | { kind: 'output'; name: string; callId?: string; result?: unknown; error?: string }
  | { kind: 'answer'; value: unknown; rejected?: boolean };

// A tool is executable only while offered on this step. `terminal` marks a
// tool whose result completes the turn — through finalize, or as the reply
// itself when finalize is absent. A non-terminal result is fed back through
// the item list for the next step. The description/parameters/strict fields
// carry the wire metadata a transport serializes; the loop itself only
// needs the name.
export interface TurnTool<Context, Reply> extends BoundOptions {
  name: string;
  description?: string;
  parameters?: object;
  strict?: boolean;
  terminal?: boolean;
  // Validate the entire proposed batch before executing any local operation.
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute(call: ToolCall, context: Context): Promise<unknown>;
  finalize?(result: unknown, context: Context): Reply | Promise<Reply>;
}

// The options a single turn runs under.
export interface TurnOptions<Context, Reply, Query extends { tools: readonly TurnTool<Context, Reply>[] }> {
  runtime: ReturnType<typeof import('../wasm.js').runtime>;
  /** The turn-local trajectory the runtime appends to. */
  items?: Item[];
  onRejected?: (reason: import('./events.js').Rejection) => void;
  calendar?: Required<import('../tools/calendar.js').CalendarOptions>;
  maxParallelReads?: number;
  control?: { readonly stale: boolean; apply(): Promise<void>; seal(): void };
  /** Maximum infer→dispatch iterations. */
  maxSteps: number;
  /** Build the step's tool set and prompt input from the trajectory so far. */
  query(step: number, items: readonly Item[]): Query;
  /** Derive the tool execution context for this step. */
  context(query: Query, step: number): Context;
  /** The one inference call for this step. */
  infer(query: Query, step: number): Promise<Inference>;
  // Runs after deterministic checks, before local side effects or accepting a reply.
  review(proposal: { calls: ToolCall[] } | { answer: unknown }, query: Query): Promise<boolean>;
  /** Reply when inference produces no output at all. */
  unavailable(): Reply;
  /** Reply when the step limit is reached without an accepted result. */
  exhausted(): Reply;
  /** Format an accepted inference answer as the turn reply. */
  answer(value: unknown): Reply | Promise<Reply>;
  /** Reply when the signal aborts the turn. */
  aborted?(): Reply;
  /** Cancellation for inference and tool execution. */
  signal?: AbortSignal;
}
