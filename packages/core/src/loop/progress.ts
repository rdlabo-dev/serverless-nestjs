import type { Repair } from './repair.js';
import type { ToolCall } from './turn.js';

import { signature } from '../tools/arguments.js';

type Outcome = 'accept' | 'unavailable' | 'exhausted' | Repair;

// Capability selection and model promotion are independent decisions.
function nextStep(outcome: Outcome, call?: ToolCall) {
  switch (outcome) {
    case 'accept':
      return { status: 'accepted' } as const;
    case 'unavailable':
    case 'exhausted':
      return { status: 'stop', reason: outcome } as const;
    case 'arguments':
      return { status: 'repair', reason: outcome, target: 'same', call } as const;
    case 'clarify':
      return { status: 'repair', reason: outcome, target: 'reply', call } as const;
    case 'blocked':
      return { status: 'repair', reason: outcome, target: 'reply' } as const;
    case 'lookup':
      return { status: 'repair', reason: outcome, target: 'reads' } as const;
    case 'retry':
    case 'reasoning':
    case 'unsupported':
      return { status: 'repair', reason: outcome, target: 'revise', call } as const;
  }
}

export function turnProgress() {
  const completed = new Set<string>();
  const rejected = new Set<string>();
  let next = nextStep('accept');
  let promotions = 0;
  let awaitingReview = false;

  return {
    redirect() {
      if (next.status !== 'stop') next = nextStep('accept');
      rejected.clear();
      awaitingReview = false;
    },
    // A generation that never reached review failed the output contract.
    generation() {
      if (awaitingReview) promotions++;
      awaitingReview = true;
      return promotions;
    },
    record(outcome: Outcome, call?: ToolCall) {
      awaitingReview = false;
      next = nextStep(outcome, call);
      if (next.status === 'repair' && next.target === 'revise') promotions++;
      if (call && outcome === 'arguments') rejected.add(signature(call));
      return next.status === 'accepted';
    },
    // Never overwrite an earlier stop reason (notably a failed review).
    canGenerate(remaining: number, hasCandidate = true) {
      if (next.status === 'stop') return false;
      if (remaining > 0 && (hasCandidate || next.status !== 'repair')) return true;
      next = nextStep('exhausted');
      return false;
    },
    // The reviewer can narrow the next pass, never authorize a new operation.
    // A managed reply is prose (no tools); a structured reply is a verified
    // terminal tool selected by the adapter.
    repairScope<T>(
      reads: () => readonly T[],
      reply?: string,
    ): { tools: readonly T[] } | { required: string } | undefined {
      if (next.status !== 'repair') return undefined;
      switch (next.target) {
        case 'reads':
          return { tools: reads() };
        case 'reply':
          return reply ? { required: reply } : { tools: [] };
        case 'same':
          return next.call ? { required: next.call.name } : { tools: [] };
        case 'revise':
          return undefined;
      }
    },
    // A rejected answer can need more evidence even when review missed the lookup.
    get revisingAnswer() {
      return completed.size > 0 && next.status === 'repair' && next.target === 'revise' && !next.call;
    },
    get repair() {
      return next.status === 'repair' ? next : undefined;
    },
    get stopped() {
      return next.status === 'stop' ? next.reason : undefined;
    },
    get clarifyingRejectedCall() {
      return next.status === 'repair' && next.reason === 'clarify' && !!next.call && rejected.has(signature(next.call));
    },
    repeated(call: ToolCall) {
      return rejected.has(signature(call));
    },
    completed(call: ToolCall) {
      return completed.has(signature(call));
    },
    observed(call: ToolCall) {
      completed.add(signature(call));
      // New evidence can change whether an earlier argument was justified.
      rejected.clear();
    },
  };
}
