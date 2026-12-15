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
      return { status: 'repair', reason: outcome, target: 'revise', call } as const;
  }
}

export function turnProgress() {
  const completed = new Set<string>();
  const rejected = new Set<string>();
  let next = nextStep('accept');
  // Persist the execution boundary across accepted reviews. A verdict only
  // constrains the next proposal within this boundary.
  let access: 'all' | 'reads' | 'answer' = 'all';
  let selected: string | undefined;
  let promotions = 0;
  let awaitingReview = false;

  function scope() {
    if (access === 'answer') return 'answer';
    if (next.status === 'repair') {
      if (next.target === 'reads' || (next.reason === 'retry' && next.call && access === 'reads')) return 'lookup';
    }
    return selected ? { required: selected } : access;
  }

  function requiresTool() {
    const current = scope();
    return typeof current === 'object' || current === 'lookup';
  }

  return {
    selectRead(name?: string) {
      if (access === 'all' && name && name !== 'other') selected = name;
    },
    seal() {
      if (access === 'answer') return false;
      access = 'answer';
      selected = undefined;
      return true;
    },
    redirect() {
      if (access !== 'answer') access = 'all';
      selected = undefined;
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
      next = nextStep(access === 'answer' && outcome === 'lookup' ? 'exhausted' : outcome, call);
      if (next.status === 'repair' && next.target === 'revise') promotions++;
      if (access !== 'answer' && next.status === 'repair') {
        if (next.target === 'reply') {
          access = 'answer';
          selected = undefined;
        } else if (next.target === 'reads' || (next.target === 'revise' && !call && completed.size)) {
          access = 'reads';
          selected = undefined;
        } else if (next.target === 'same') {
          selected = call?.name;
        } else if (outcome === 'retry' && selected && call) {
          selected = undefined;
          access = 'reads';
        }
      }
      if (call && outcome === 'arguments') rejected.add(signature(call));
      return next.status === 'accepted';
    },
    // Never overwrite an earlier stop reason (notably a failed review).
    canGenerate(remaining: number, hasTool = true, reply: 'tool' | 'text' = 'tool') {
      if (next.status === 'stop') return false;
      // A text reply can satisfy a clarification, never a required lookup.
      const needsCandidate = requiresTool() || (reply === 'tool' && next.status === 'repair');
      if (remaining > 0 && (hasTool || !needsCandidate)) return true;
      next = nextStep('exhausted');
      return false;
    },
    get scope() {
      return scope();
    },
    get requiresTool() {
      return requiresTool();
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
      if (selected && access !== 'answer') access = 'reads';
      selected = undefined;
      completed.add(signature(call));
      // New evidence can change whether an earlier argument was justified.
      rejected.clear();
    },
  };
}
