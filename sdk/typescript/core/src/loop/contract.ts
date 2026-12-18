import type { Inference } from '../providers/contract.js';
import type { BoundOptions } from '../tools/declaration.js';
import type { ToolCall } from '../tools/call.js';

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
  // Optional argument check applied when the step's verdicts are fixed —
  // a failing call is recorded 'invalid' without dispatching, so 'each'
  // never runs a sibling ahead of its rejection. When absent, argument
  // validation inside execute stays the tool's own concern.
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute(call: ToolCall, context: Context): Promise<unknown>;
  finalize?(result: unknown, context: Context): Reply | Promise<Reply>;
}

// The options a single turn runs under.
export interface TurnOptions<Context, Reply, Query extends { tools: readonly TurnTool<Context, Reply>[] }> {
  /** The turn-local trajectory the runtime appends to. */
  items?: Item[];
  onRejected?: (reason: import('../conversation/events.js').Rejection) => void;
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
  /** Metered tokens after every inference call. */
  usage(tokens: number): void;
  /** Called once per tool dispatch with the tool name. */
  onTool?(name: string): void;
  // Runs after deterministic checks, before local side effects or accepting a reply.
  review?(proposal: { calls: ToolCall[] } | { answer: unknown }, query: Query): Promise<boolean>;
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
  // 'single' (default): the step must propose exactly one call or nothing
  // executes — multiple calls are rejected as 'invalid'. Provider-executed
  // calls are not local proposals and do not count toward the limit; a
  // provider-invalidated call still does. 'each' dispatches every offered
  // call in order — the valid subset may execute while siblings are
  // recorded as errors (partial execution is its contract), but the whole
  // response is always validated before the first tool runs.
  dispatch?: 'single' | 'each';
}
