import policy from './policy.js';
import type { Inference } from '../providers/contract.js';
export type { Inference } from '../providers/contract.js';
import { signature } from '../tools/arguments.js';
import { readBatch } from './parallel.js';
import { completedRead, isRead, lookup } from '../tools/reads.js';
import { checkBoundTool, type BoundOptions } from '../tools/contract.js';
import { dispatchCall, type ToolCall } from '../tools/arguments.js';

export type { ToolCall } from '../tools/arguments.js';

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
  onRejected?: (reason: import('../conversation/event-types.js').Rejection) => void;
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
  const items = options.items ?? [];
  const canceled = () => options.signal?.aborted === true;
  for (let step = 0; step < options.maxSteps; step++) {
    if (canceled()) {
      return options.aborted?.() ?? options.exhausted();
    }
    if (options.control?.stale) {
      await options.control.apply();
      if (canceled()) return options.aborted?.() ?? options.exhausted();
    }
    const query = options.query(step, items);
    for (const tool of query.tools) checkBoundTool(tool);
    let result: Inference;
    try {
      result = await options.infer(query, step);
    } catch (error) {
      if (canceled()) {
        return options.aborted?.() ?? options.exhausted();
      }
      throw error;
    }
    options.usage(result.tokens);
    // Steering replaces a draft. It cannot reopen a terminal provider failure.
    if (result.status === 'unavailable') {
      return canceled() ? (options.aborted?.() ?? options.exhausted()) : options.unavailable();
    }
    if (options.control?.stale) continue;
    if (result.status === 'answer') {
      // A sampled answer is recorded even when the signal landed first —
      // the trajectory keeps what the model produced; the reply stays
      // aborted.
      items.push({ kind: 'answer', value: result.answer });
      if (canceled()) {
        return options.aborted?.() ?? options.exhausted();
      }
      let reply: Reply;
      try {
        if (options.review) {
          const accepted = await options.review({ answer: result.answer }, query);
          if (canceled()) return options.aborted?.() ?? options.exhausted();
          if (options.control?.stale) {
            items.pop();
            continue;
          }
          if (!accepted) {
            items[items.length - 1] = { kind: 'answer', value: result.answer, rejected: true };
            continue;
          }
        }
        options.control?.seal();
        reply = await options.answer(result.answer);
      } catch (error) {
        if (canceled()) {
          return options.aborted?.() ?? options.exhausted();
        }
        throw error;
      }
      return canceled() ? (options.aborted?.() ?? options.exhausted()) : reply;
    }
    // Remote execution cannot produce a receipt for a locally dispatched tool.
    if (result.calls.some(call => call.providerExecuted && query.tools.some(tool => tool.terminal && tool.name === call.name))) {
      options.onRejected?.('unavailable');
      return canceled() ? (options.aborted?.() ?? options.exhausted()) : options.exhausted();
    }
    result = { ...result, calls: result.calls.map((call) => dispatchCall(call, 'agent', options.calendar)) };
    // 'single' counts every proposed call — provider-executed calls are the
    // exception: they were never proposed for local dispatch.
    const withinLimit = result.calls.length <= (options.maxParallelReads ?? 1);
    const readsOnly = result.calls.length > 1 && withinLimit && result.calls.every((call) => {
      const tool = query.tools.find((t) => t.name === call.name);
      return tool && !tool.terminal && (lookup in tool || isRead(tool)) && !call.providerExecuted;
    });
    const parallel = result.calls.length > 1 &&
      policy.batch[withinLimit ? 'within' : 'over'][readsOnly ? 'reads' : 'mixed'] === 'parallel';
    const singleViolation =
      !parallel &&
      (options.dispatch ?? 'single') === 'single' &&
      result.calls.filter((call) => call.providerExecuted !== true).length !== 1;
    // Every call's verdict is fixed before any tool executes, so an 'each'
    // dispatch never runs one call before the rest of the response has been
    // classified.
    const ambiguous = invalidCallIds(result.calls.map((call) => call.id));
    const keys = new Set<string>();
    const checks = await Promise.all(
      result.calls.map(async (call) => {
        if (call.id !== undefined && ambiguous.has(call.id)) return 'invalid' as const;
        if (call.providerExecuted === true) {
          return 'provider' as const;
        }
        if (call.invalid === true || singleViolation) {
          return 'invalid' as const;
        }
        const tool = query.tools.find((candidate) => candidate.name === call.name);
        if (!tool) {
          return 'not_offered' as const;
        }
        try {
          if ((await tool.validate?.(call)) === false) return 'invalid' as const;
          // Compare the transformed value a tool would receive, independent of provider IDs.
          if (parallel || completedRead in tool) {
            const key = signature(call);
            keys.add(key);
            if (completedRead in tool && typeof tool[completedRead] === 'function' && tool[completedRead](key))
              return 'completed' as const;
          }
          return 'execute' as const;
        } catch (error) {
          if (canceled()) {
            return 'skipped' as const;
          }
          throw error;
        }
      }),
    );
    // All signatures are now available, including repeated reads from earlier steps.
    const duplicate = parallel && checks.every(v => v === 'execute' || v === 'completed') && keys.size < checks.length;
    const rejection = policy.rejection[checks.includes('completed') ? 'completed' : 'fresh'][duplicate ? 'duplicate' : 'distinct'];
    const verdicts = checks.map(v => v === 'completed' ? (rejection ? 'invalid' : 'execute') : v);
    // context() resolves at most once per step — the host callback is not
    // re-invoked for a second executable call or a terminal finalize.
    let context: Context | undefined;
    let contextReady = false;
    const resolved = () => {
      if (!contextReady) {
        context = options.context(query, step);
        contextReady = true;
      }
      return context as Context;
    };
    // The trajectory records every emitted call and its outcome — calls the
    // turn ends before reaching (a terminal result, cancellation) keep their
    // recorded verdict, 'skipped' for ones that were executable.
    const recordOutcome = (index: number, verdict: 'provider' | 'invalid' | 'not_offered' | 'skipped' | 'rejected') => {
      const call = result.calls[index]!;
      items.push({ kind: 'call', ...call, step });
      items.push(
        verdict === 'provider'
          ? {
              kind: 'output',
              name: call.name,
              ...(call.id !== undefined && { callId: call.id }),
              ...(call.result !== undefined ? { result: call.result } : { error: call.error || 'provider_executed' }),
            }
          : { kind: 'output', name: call.name, ...(call.id !== undefined && { callId: call.id }), error: verdict },
      );
    };
    // Records every call from `fromIndex` on without dispatching — the
    // trajectory keeps them when the turn ends early.
    const recordRest = (fromIndex: number) => {
      for (let rest = fromIndex; rest < result.calls.length; rest++) {
        const restVerdict = verdicts[rest]!;
        recordOutcome(rest, restVerdict === 'execute' ? 'skipped' : restVerdict);
      }
    };
    // Aborted after sampling: the emitted calls are recorded before the
    // aborted reply, so the trajectory never loses what the model produced.
    if (canceled()) {
      recordRest(0);
      return options.aborted?.() ?? options.exhausted();
    }
    if (options.control?.stale) continue;
    // One private decision per rejected proposal batch, before any dispatch.
    if (result.rejection) options.onRejected?.(result.rejection);
    else if (singleViolation && result.calls.length > 1) options.onRejected?.('multiple_calls');
    else if (
      verdicts.includes('not_offered') ||
      result.calls.some((call) => !call.providerExecuted && !query.tools.some((tool) => tool.name === call.name))
    )
      options.onRejected?.('unavailable');
    else if (rejection === 'duplicate_call') options.onRejected?.('multiple_calls');
    else if (verdicts.includes('invalid')) options.onRejected?.('invalid_arguments');
    if (parallel && (rejection || verdicts.some(v => v !== 'execute'))) {
      recordRest(0);
      continue;
    }
    if (options.review && verdicts.includes('execute')) {
      const calls = result.calls.filter((_, index) => verdicts[index] === 'execute');
      let accepted: boolean;
      try {
        accepted = true;
        for (const group of parallel ? calls.map((call) => [call]) : [calls]) {
          if (canceled() || options.control?.stale || !(await options.review({ calls: group }, query))) {
            accepted = false;
            break;
          }
        }
      } catch (error) {
        if (!canceled()) throw error;
        recordRest(0);
        return options.aborted?.() ?? options.exhausted();
      }
      if (canceled()) {
        recordRest(0);
        return options.aborted?.() ?? options.exhausted();
      }
      if (options.control?.stale) continue;
      if (!accepted) {
        options.onRejected?.('review_rejected');
        verdicts.forEach((verdict, index) => recordOutcome(index, verdict === 'execute' ? 'rejected' : verdict));
        continue;
      }
    }
    if (parallel) {
      const context = resolved();
      try {
        await readBatch(result.calls, step, items, async (call) => {
          if (canceled() || options.control?.stale) return;
          options.onTool?.(call.name);
          if (canceled() || options.control?.stale) return;
          return query.tools.find((t) => t.name === call.name)!.execute(call, context);
        });
      } catch (error) {
        if (!canceled()) throw error;
      }
      if (canceled()) return options.aborted?.() ?? options.exhausted();
      continue;
    }
    for (const [index, call] of result.calls.entries()) {
      const verdict = verdicts[index]!;
      if (verdict !== 'execute') {
        recordOutcome(index, verdict);
        continue;
      }
      items.push({ kind: 'call', ...call, step });
      const tool = query.tools.find((candidate) => candidate.name === call.name)!;
      const skipped = () => {
        items.push({
          kind: 'output',
          name: call.name,
          ...(call.id !== undefined && { callId: call.id }),
          error: 'skipped',
        });
        recordRest(index + 1);
        return options.aborted?.() ?? options.exhausted();
      };
      if (canceled()) {
        return skipped();
      }
      // context() is host code — it may abort the signal itself or throw
      // through signal.throwIfAborted().
      let callContext: Context;
      try {
        callContext = resolved();
      } catch (error) {
        if (canceled()) {
          return skipped();
        }
        throw error;
      }
      if (canceled()) {
        return skipped();
      }
      let value: unknown;
      try {
        if (!(lookup in tool) && !isRead(tool)) options.control?.seal();
        options.onTool?.(call.name);
        if (canceled()) return skipped();
        value = await tool.execute(call, callContext);
      } catch (error) {
        if (canceled()) {
          items.push({
            kind: 'output',
            name: call.name,
            ...(call.id !== undefined && { callId: call.id }),
            error: 'aborted',
          });
          recordRest(index + 1);
          return options.aborted?.() ?? options.exhausted();
        }
        throw error;
      }
      if (canceled()) {
        items.push({
          kind: 'output',
          name: call.name,
          ...(call.id !== undefined && { callId: call.id }),
          ...(value !== undefined ? { result: value } : { error: 'rejected' }),
        });
        recordRest(index + 1);
        return options.aborted?.() ?? options.exhausted();
      }
      if (value === undefined) {
        items.push({
          kind: 'output',
          name: call.name,
          ...(call.id !== undefined && { callId: call.id }),
          error: 'rejected',
        });
        continue;
      }
      items.push({ kind: 'output', name: call.name, ...(call.id !== undefined && { callId: call.id }), result: value });
      if (tool.terminal) {
        recordRest(index + 1);
        let reply: Reply;
        try {
          reply = tool.finalize ? await tool.finalize(value, resolved()) : (value as Reply);
        } catch (error) {
          if (canceled()) {
            return options.aborted?.() ?? options.exhausted();
          }
          throw error;
        }
        return canceled() ? (options.aborted?.() ?? options.exhausted()) : reply;
      }
    }
  }
  if (canceled()) {
    return options.aborted?.() ?? options.exhausted();
  }
  return options.exhausted();
}
