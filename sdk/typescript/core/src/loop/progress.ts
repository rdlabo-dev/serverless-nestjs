import { Outcome } from './abi.js';
import { binding, runtime, type Binding } from './runtime.js';
import prompts from './prompts.js';
import type { Repair } from './repair.js';
import type { ToolCall } from '../tools/call.js';
import { signature } from '../tools/arguments.js';

const outcomes = {
  accept: Outcome.Accept,
  retry: Outcome.Retry,
  arguments: Outcome.Arguments,
  lookup: Outcome.Lookup,
  clarify: Outcome.Clarify,
  blocked: Outcome.Blocked,
  unavailable: Outcome.Unavailable,
  exhausted: Outcome.Exhausted,
};
const repairs: Partial<Record<Outcome, Repair>> = {
  [Outcome.Retry]: 'retry',
  [Outcome.Arguments]: 'arguments',
  [Outcome.Lookup]: 'lookup',
  [Outcome.Clarify]: 'clarify',
  [Outcome.Blocked]: 'blocked',
};
export function turnProgress(restoredReads = false) {
  const instance = runtime();
  const { core, id } = instance;
  let selected: string | undefined;
  let proposal: ToolCall | undefined;
  const repeated = (call: ToolCall) => !!core.repeated(id(signature(call)));
  return {
    core,
    binding: { [binding]: instance } as Binding,
    selectRead(name?: string) {
      if (name && name !== 'other' && core.select()) selected = name;
    },
    redirect: core.redirect,
    generation: core.generation,
    record(outcome: keyof typeof outcomes, call?: ToolCall, read = false, operation = false) {
      if (outcome === 'arguments' && call) selected = call.name;
      proposal = outcome === 'lookup' || outcome === 'blocked' ? undefined : call;
      const identify = outcome === 'arguments' || (operation && (read ? outcome === 'lookup' : outcome === 'retry'));
      return !!core.record(outcomes[outcome], call && identify ? id(signature(call)) : 0, !!call, read, restoredReads);
    },
    canGenerate(remaining: number, hasTool = true, reply: 'tool' | 'text' = 'tool') {
      return !!core.can_generate(remaining, hasTool, reply === 'text');
    },
    get selection() {
      return {
        all: !!core.offers_all(),
        reads: !!core.offers_reads(),
        replies: !!core.offers_replies(),
        required: core.offers_named() ? selected : undefined,
      };
    },
    get replyOnly() {
      return !core.offers_reads() && !core.offers_named();
    },
    get repair() {
      const reason = repairs[core.outcome()];
      return reason ? ({ status: 'repair', reason, call: proposal } as const) : undefined;
    },
    get stopped() {
      const outcome = core.outcome();
      return outcome === Outcome.Unavailable
        ? ('unavailable' as const)
        : outcome === Outcome.Exhausted
          ? ('exhausted' as const)
          : undefined;
    },
    get clarifyingRejectedCall() {
      return core.outcome() === Outcome.Clarify && !!proposal && repeated(proposal);
    },
    repeated,
    get readFeedback() {
      return core.evidence() ? prompts.completedRead : undefined;
    },
    observed(call: ToolCall) {
      core.observed(id(signature(call)));
    },
  };
}
