import { stepLimit } from '../usage/invocation.js';
import prompts from './prompts.js';
import policy from './policy.js';
import type { TurnTool, TurnOptions } from '../types/turn.js';
import { Command, Verdict, Reason, Outcome } from './abi.js';
import { discardedCalls } from '../providers/inference.js';
import type { Inference } from '../types/provider.js';
import { hasUndeclaredFields } from '../tools/schema.js';
import { isOperation } from '../tools/terminal.js';
import { signature, lostTargets } from '../tools/arguments.js';
import { readBatch } from './parallel.js';
import { isRead, lookup } from '../tools/reads.js';
import { checkBoundTool } from '../tools/contract.js';
import { dispatchCall } from '../tools/arguments.js';
import type { ToolCall } from '../types/tool.js';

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

// Runs one turn: sample, dispatch only calls for tools offered on that step,
// record every call, output and answer in items, and repeat until a terminal
// result, a plain answer, step exhaustion, provider failure, or cancellation.
// Cancellation is checked between steps, after sampling, before each
// execution, and after execution and answer — work that completes
// after the signal is recorded in the trajectory but never becomes the reply;
// `aborted` produces that reply. Rejections from infer, execute, or answer
// while the signal is set take the same path. Other errors propagate. execute returns the
// result, or undefined to reject the call for a retry; a thrown error is the
// caller's responsibility. Call items carry the emitting step so renderers
// can reconstruct one inference's calls into a single message.
/** Run one turn: infer → meter → validate → review → dispatch, until a reply or `maxSteps`. */
export async function runTurn<Context, Reply, Query extends { tools: readonly TurnTool<Context>[] }>(
  options: TurnOptions<Context, Reply, Query>,
): Promise<Reply> {
  const { core: host, id } = options.runtime;
  host.start(stepLimit(options.maxSteps));
  const items = options.items ?? [];
  const canceled = () => options.signal?.aborted === true;
  const stale = () => options.control?.stale === true;
  let step = 0;
  let query!: Query;
  let result!: Inference;
  let answer: unknown;
  let calls: ToolCall[] = [];
  let context: { value: Context } | undefined;
  const resolved = () => (context ??= { value: options.context(query) }).value;
  const offered = (call: ToolCall) => query.tools.find(t => t.name === call.name);
  let value: unknown;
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
        return output(
          call,
          undefined,
          fallback === 'rejected' && host.unexecuted_read() ? prompts.repairs.unexecutedRead : fallback,
        );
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
      options.maxParallelReads ?? policy.defaultParallelReads,
      reads,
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
        if (canceled()) return options.aborted();
        step = host.step();
        context = undefined;
        query = options.query(step);
        for (const tool of query.tools) checkBoundTool(tool);
        try {
          result = await options.infer(query);
        } catch (error) {
          if (canceled()) return options.aborted();
          throw error;
        }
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
        command = host.recorded_answer(canceled());
        break;
      case Command.ReviewAnswer: {
        let accepted;
        try {
          accepted = await options.review({ answer }, query);
        } catch (error) {
          if (canceled()) return options.aborted();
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
        return canceled() ? options.aborted() : options.exhausted();
      case Command.Validate: {
        calls = calls.map(call => dispatchCall(call, 'agent'));
        const undeclaredOperation = await validate();
        const proposed = (discardedCalls.get(result) ?? calls).filter(call => !call.providerExecuted).map(offered);
        const operation = proposed.some(tool => tool && isOperation(tool));
        const replyTool = proposed.some(tool => tool?.terminal && !isOperation(tool));
        command = host.validated(canceled(), stale(), undeclaredOperation, operation, replyTool);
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
          if (!canceled() && !stale()) accepted = await options.review({ calls: group }, query);
        } catch (error) {
          if (!canceled()) throw error;
        }
        const operation = group.some(call => isOperation(offered(call)!));
        command = host.reviewed(accepted, canceled(), stale(), operation);
        if (command === Command.Declined) options.onRejected?.('review_rejected');
        break;
      }
      case Command.RejectBatch:
      case Command.SkipBatch:
        if (command === Command.RejectBatch) options.onRejected?.('review_rejected');
        rest(0, command === Command.RejectBatch ? 'rejected' : 'skipped');
        command = host.next(canceled());
        break;
      case Command.Declined: {
        rest(0, 'rejected');
        if (canceled()) return options.aborted();
        if (stale()) {
          command = host.next(false);
          break;
        }
        options.control?.seal();
        const reason = host.outcome() === Outcome.Clarify ? 'clarify' : 'blocked';
        return options.declined?.(prompts.declinedOperation[reason]) ?? options.unavailable();
      }
      case Command.Parallel: {
        const ctx = resolved();
        try {
          await readBatch(calls, step, items, async call => {
            if (canceled() || stale()) return;
            return offered(call)!.execute(call, ctx);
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
        items.push({ kind: 'call', ...call, step });
        let started = false;
        value = undefined;
        try {
          if (!canceled()) resolved();
          if (!canceled()) {
            started = true;
            if (!(lookup in tool) && !isRead(tool)) options.control?.seal();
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
            reply = value as Reply;
          }
        } catch (error) {
          if (canceled()) return options.aborted();
          throw error;
        }
        command = host.finished(canceled());
        break;
      case Command.Done:
        return reply;
      case Command.Aborted:
        return options.aborted();
      case Command.Exhausted:
        return options.exhausted();
      case Command.Unavailable:
        return options.unavailable();
      default:
        throw new Error('Invalid turn command');
    }
  }
}
