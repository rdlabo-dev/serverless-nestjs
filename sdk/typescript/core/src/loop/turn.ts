import { Command, Verdict, Reason } from './abi.js';
import { binding, runtime } from './runtime.js';
import { discardedCalls } from '../providers/inference.js';
import type { Inference } from '../providers/contract.js';
export type { Inference } from '../providers/contract.js';
import { hasUndeclaredFields } from '../tools/schema.js';
import { isOperation } from '../tools/terminal.js';
import { signature, lostTargets } from '../tools/arguments.js';
import { readBatch } from './parallel.js';
import { isRead, lookup } from '../tools/reads.js';
import { checkBoundTool } from '../tools/contract.js';
import type { BoundOptions } from '../tools/declaration.js';
import { dispatchCall } from '../tools/arguments.js';
import type { ToolCall } from '../tools/call.js';

export type { ToolCall } from '../tools/call.js';

// Omitted IDs are valid for local adapters. An explicit ID must identify
// exactly one call in this inference, including provider-executed calls.
export function invalidCallIds(ids: readonly (string | undefined)[]) {
  const seen = new Set<string>();
  const invalid = new Set<string>();
  for (const id of ids) {
    if (id === undefined) continue;
    if (!id.trim() || seen.has(id)) invalid.add(id);
    seen.add(id);
  }
  return invalid;
}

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

// Runs one turn: sample, dispatch only calls for tools offered on that step,
// record every call, output and answer in items, and repeat until a terminal
// result, a plain answer, step exhaustion, provider failure, or cancellation.
// Cancellation is checked between steps, after sampling, before each
// execution, and after execution, finalize, and answer — work that completes
// after the signal is recorded in the trajectory but never becomes the reply;
// `aborted` produces that reply, falling back to `exhausted` when unset. A
// rejection thrown by infer, execute, finalize, or answer while the signal is
// set takes the same path; other thrown errors propagate. execute returns the
// result, or undefined to reject the call for a retry; a thrown error is the
// caller's responsibility. Call items carry the emitting step so renderers
// can reconstruct one inference's calls into a single message.
/** Run one turn: infer → meter → validate → review → dispatch, until a reply or `maxSteps`. */
export async function runTurn<Context, Reply, Query extends { tools: readonly TurnTool<Context, Reply>[] }>(
  options: TurnOptions<Context, Reply, Query>,
): Promise<Reply> {
  if (!Number.isSafeInteger(options.maxSteps) || options.maxSteps < 1) {
    throw new Error('runTurn requires at least one step');
  }
  const shared = (options as { [binding]?: ReturnType<typeof runtime> })[binding];
  const { core: host, id } = shared ?? runtime();
  host.start(options.maxSteps);
  const items = options.items ?? [];
  const canceled = () => options.signal?.aborted === true;
  const stale = () => options.control?.stale === true;
  const aborted = () => options.aborted?.() ?? options.exhausted();
  let step = 0;
  let query!: Query;
  let result!: Inference;
  let answer: unknown;
  let calls: ToolCall[] = [];
  let context: { value: Context } | undefined;
  const resolved = () => (context ??= { value: options.context(query, step) }).value;
  const offered = (call: ToolCall) => query.tools.find(t => t.name === call.name);
  let value: unknown;
  let executedTool!: TurnTool<Context, Reply>;
  let reply!: Reply;

  function output(call: ToolCall, result?: unknown, error?: string) {
    items.push({
      kind: 'output',
      name: call.name,
      ...(call.id !== undefined && { callId: call.id }),
      ...(result !== undefined ? { result } : { error }),
    });
  }
  function record(index: number, fallback: 'skipped' | 'rejected') {
    const call = calls[index];
    items.push({ kind: 'call', ...call, step });
    switch (host.verdict(index)) {
      case Verdict.Provider:
        return output(call, call.result, call.error || 'provider_executed');
      case Verdict.Invalid:
        return output(call, undefined, 'invalid');
      case Verdict.NotOffered:
        return output(call, undefined, 'not_offered');
      default:
        return output(call, undefined, fallback);
    }
  }
  function rest(from = 0, fallback: 'skipped' | 'rejected' = 'skipped') {
    for (let i = from; i < calls.length; i++) record(i, fallback);
  }

  async function validate() {
    const ambiguous = invalidCallIds(calls.map(c => c.id));
    const reads =
      calls.length > 1 &&
      calls.every(call => {
        const tool = offered(call);
        return tool && !tool.terminal && (lookup in tool || isRead(tool)) && !call.providerExecuted;
      });
    host.begin(
      calls.length,
      calls.filter(c => c.providerExecuted !== true).length,
      options.maxParallelReads ?? 1,
      reads,
      options.dispatch === 'each',
    );
    const checked = await Promise.all(
      calls.map(async (call, i) => {
        const tool = offered(call);
        if (
          !host.check(
            i,
            call.id !== undefined && ambiguous.has(call.id),
            call.providerExecuted === true,
            call.invalid === true,
            !!tool,
          )
        )
          return;
        try {
          const valid = (await tool!.validate?.(call)) !== false;
          const key =
            valid && (host.parallel() || (host.evidence() && tool && (lookup in tool || isRead(tool))))
              ? id(signature(call))
              : 0;
          host.checked(i, valid, key);
          return true;
        } catch (error) {
          if (!canceled()) throw error;
        }
      }),
    );
    // Batch restrictions may skip validation. Inspect only the rejected inputs,
    // without running application validators or transforms on discarded calls.
    const discarded = discardedCalls.get(result);
    return (discarded ?? calls).some((call, i) => {
      if (call.providerExecuted || (!discarded && host.verdict(i) !== Verdict.Invalid)) return false;
      const tool = offered(call);
      if (!tool?.parameters || !isOperation(tool)) return false;
      // A discarded call has no parsed value to compare. Never infer that
      // an untagged union preserved its target just because parsing was skipped.
      const unchecked = discarded || !checked[i] ? new Set<object>() : undefined;
      return lostTargets.has(call) || hasUndeclaredFields(tool.parameters, call.args, unchecked) || !!unchecked?.size;
    });
  }

  // Only Rust advances the cursor, chooses the review unit or starts another inference.
  let command = host.next(canceled());
  for (;;) {
    switch (command) {
      case Command.Infer: {
        if (stale()) await options.control!.apply();
        if (canceled()) return aborted();
        step = host.step();
        context = undefined;
        query = options.query(step, items);
        for (const tool of query.tools) checkBoundTool(tool);
        try {
          result = await options.infer(query, step);
        } catch (error) {
          if (canceled()) return aborted();
          throw error;
        }
        options.usage(result.tokens);
        calls = result.status === 'calls' ? result.calls : [];
        answer = result.status === 'answer' ? result.answer : undefined;
        command = host.sampled(
          result.status === 'unavailable',
          result.status === 'answer',
          canceled(),
          stale(),
          calls.some(call => call.providerExecuted && query.tools.some(t => t.terminal && t.name === call.name)),
        );
        break;
      }
      case Command.RecordAnswer:
        items.push({ kind: 'answer', value: answer });
        command = host.recorded_answer(canceled(), !!options.review);
        break;
      case Command.ReviewAnswer: {
        let accepted;
        try {
          accepted = await options.review!({ answer }, query);
        } catch (error) {
          if (canceled()) return aborted();
          throw error;
        }
        command = host.reviewed_answer(accepted, canceled(), stale());
        break;
      }
      case Command.DiscardAnswer:
        items.pop();
        command = host.next(canceled());
        break;
      case Command.RejectAnswer:
        items[items.length - 1] = { kind: 'answer', value: answer, rejected: true };
        command = host.next(canceled());
        break;
      case Command.RemoteTerminal:
        options.onRejected?.('unavailable');
        return canceled() ? aborted() : options.exhausted();
      case Command.Validate: {
        calls = calls.map(call => dispatchCall(call, 'agent', options.calendar));
        const undeclaredOperation = await validate();
        command = host.validated(canceled(), stale(), !!options.review, undeclaredOperation);
        if (!canceled() && !stale()) {
          const reasons = {
            [Reason.None]: undefined,
            [Reason.Multiple]: 'multiple_calls',
            [Reason.Unavailable]: 'unavailable',
            [Reason.Invalid]: 'invalid_arguments',
          } as const;
          const reason = (result.status === 'calls' && result.rejection) || reasons[host.reason()];
          if (reason) options.onRejected?.(reason);
        }
        break;
      }
      case Command.Review:
      case Command.ReviewOne: {
        const group =
          command === Command.ReviewOne
            ? [calls[host.cursor()]]
            : calls.filter((_, i) => host.verdict(i) === Verdict.Execute);
        let accepted = false;
        try {
          if (!canceled() && !stale()) accepted = await options.review!({ calls: group }, query);
        } catch (error) {
          if (!canceled()) throw error;
        }
        command = host.reviewed(accepted, canceled(), stale());
        break;
      }
      case Command.RejectBatch:
      case Command.SkipBatch:
        if (command === Command.RejectBatch) options.onRejected?.('review_rejected');
        rest(0, command === Command.RejectBatch ? 'rejected' : 'skipped');
        command = host.next(canceled());
        break;
      case Command.Parallel: {
        const ctx = resolved();
        try {
          await readBatch(calls, step, items, async call => {
            if (canceled() || stale()) return;
            options.onTool?.(call.name);
            if (!canceled() && !stale()) return offered(call)!.execute(call, ctx);
          });
        } catch (error) {
          if (!canceled()) throw error;
        }
        command = host.next(canceled());
        break;
      }
      case Command.Record:
        record(host.cursor(), 'skipped');
        command = host.executed(false, canceled());
        if (command === Command.Aborted) rest(host.cursor());
        break;
      case Command.Execute: {
        const call = calls[host.cursor()];
        const tool = offered(call)!;
        executedTool = tool;
        items.push({ kind: 'call', ...call, step });
        let started = false;
        value = undefined;
        try {
          if (!canceled()) resolved();
          if (!canceled()) {
            started = true;
            if (!(lookup in tool) && !isRead(tool)) options.control?.seal();
            options.onTool?.(call.name);
          }
          if (canceled()) output(call, undefined, 'skipped');
          else {
            value = await tool.execute(call, resolved());
            output(call, value, 'rejected');
          }
        } catch (error) {
          if (!canceled()) throw error;
          output(call, undefined, started ? 'aborted' : 'skipped');
        }
        command = host.executed(!!tool.terminal && value !== undefined, canceled());
        if (command === Command.Aborted || command === Command.Finalize) rest(host.cursor());
        break;
      }
      case Command.Answer:
      case Command.Finalize:
        try {
          if (command === Command.Answer) {
            options.control?.seal();
            reply = await options.answer(answer);
          } else {
            const tool = executedTool;
            reply = tool.finalize ? await tool.finalize(value, resolved()) : (value as Reply);
          }
        } catch (error) {
          if (canceled()) return aborted();
          throw error;
        }
        command = host.finished(canceled());
        break;
      case Command.Done:
        return reply;
      case Command.Aborted:
        return aborted();
      case Command.Exhausted:
        return options.exhausted();
      case Command.Unavailable:
        return options.unavailable();
      default:
        throw new Error('Invalid turn command');
    }
  }
}
