import policy from './policy.js';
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
  let access: keyof typeof policy.access = 'all';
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
    if (access === 'required') return { required: selected! };
    return access === 'stop' ? 'answer' : access;
  }

  return {
    selectRead(name?: string) {
      if (access === 'all' && name && name !== 'other') {
        selected = name;
        access = 'required';
      }
    },
    seal,
    redirect() {
      // Control seals steering before a write. Only a provisional review
      // boundary can be superseded here, never a completed action.
      if (next.status === 'stop') return;
      access = policy.access[access].redirect;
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
      if (outcome === 'unavailable' || outcome === 'exhausted') {
        next = nextStep(outcome);
        return false;
      }
      const row = policy.access[access];
      if (outcome === 'retry') {
        promotions++;
        // Restored evidence limits retries but remains replayable from the journal.
        const kind = !call ? 'answer' : read ? 'read' : 'action';
        access = row.retry[kind][restoredReads || completed.size ? 'present' : 'none'];
      } else {
        if (outcome === 'arguments' && call) {
          rejected.add(signature(call));
          selected = call.name;
        }
        access = row[outcome];
      }
      next = nextStep(access === 'stop' ? 'exhausted' : outcome, call);
      return next.status === 'accepted';
    },
    // Never overwrite an earlier stop reason (notably a failed review).
    canGenerate(remaining: number, hasTool = true, reply: 'tool' | 'text' = 'tool') {
      if (next.status === 'stop') return false;
      // A text reply can satisfy a clarification, never a required lookup.
      const needsCandidate = policy.access[access].requiresTool || (reply === 'tool' && next.status === 'repair');
      if (remaining > 0 && (hasTool || !needsCandidate)) return true;
      next = nextStep('exhausted');
      return false;
    },
    get scope() {
      return scope();
    },
    get requiresTool() {
      return policy.access[access].requiresTool;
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
    // Native validators may transform arguments. Compare the actual dispatch value.
    validate(tool: { validate?(call: ToolCall): boolean | Promise<boolean> }) {
      return async (call: ToolCall) => {
        if ((await tool.validate?.(call)) === false) return false;
        return !policy.rejection[completed.has(signature(call)) ? 'completed' : 'fresh'].distinct;
      };
    },
    observed(call: ToolCall) {
      access = policy.access[access].observed;
      selected = undefined;
      completed.add(signature(call));
      // New evidence can change whether an earlier argument was justified.
      rejected.clear();
    },
  };
}
