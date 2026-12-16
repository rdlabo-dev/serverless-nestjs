import prompts from './prompts.js';
import type { Repair } from './repair.js';
import type { ToolCall } from './turn.js';

import { signature } from '../tools/arguments.js';

type Outcome = 'accept' | 'unavailable' | 'exhausted' | Repair;

function nextStep(reason: Outcome, call?: ToolCall) {
  if (reason === 'accept') return { status: 'accepted' } as const;
  if (reason === 'unavailable' || reason === 'exhausted') return { status: 'stop', reason } as const;
  // A new lookup or a blocker supersedes the previous proposal.
  return { status: 'repair', reason, call: reason === 'lookup' || reason === 'blocked' ? undefined : call } as const;
}

export function turnProgress(restoredReads = false) {
  const completed = new Set<string>();
  const rejected = new Set<string>();
  let next = nextStep('accept');
  // Persist the execution boundary across accepted reviews. A verdict only
  // constrains the next proposal within this boundary.
  let access: 'all' | 'reads' | 'answer' = 'all';
  let selected: string | undefined;
  let promotions = 0;
  let awaitingReview = false;

  function seal() {
    if (access === 'answer') return false;
    access = 'answer';
    selected = undefined;
    return true;
  }

  function scope() {
    if (access === 'answer') return 'answer';
    if (next.status === 'repair') {
      if (next.reason === 'lookup' || (next.reason === 'retry' && next.call && access === 'reads')) return 'lookup';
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
    seal,
    redirect() {
      // Control seals steering before a write. Only a provisional review
      // boundary can be superseded here, never a completed action.
      if (next.status === 'stop') return;
      access = 'all';
      completed.clear();
      selected = undefined;
      next = nextStep('accept');
      rejected.clear();
      awaitingReview = false;
    },
    // A generation that never reached review failed the output contract.
    generation() {
      if (awaitingReview) promotions++;
      awaitingReview = true;
      return promotions;
    },
    record(outcome: Outcome, call?: ToolCall, read = false) {
      awaitingReview = false;
      next = nextStep(access === 'answer' && outcome === 'lookup' ? 'exhausted' : outcome, call);
      if (outcome === 'retry') promotions++;
      if (call && outcome === 'arguments') rejected.add(signature(call));
      if (next.status !== 'repair' || access === 'answer') return next.status === 'accepted';

      // Restored evidence limits retries, but its calls can still replay from the journal.
      const hasEvidence = restoredReads || completed.size > 0;
      const retryRead = outcome === 'retry' && (selected !== undefined || (hasEvidence && (!call || read)));
      if (outcome === 'clarify' || outcome === 'blocked') seal();
      else if (outcome === 'arguments') selected = call?.name;
      else if (outcome === 'lookup' || retryRead) {
        access = 'reads';
        selected = undefined;
      }
      return false;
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
    get readFeedback() {
      return completed.size ? prompts.completedRead : undefined;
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
