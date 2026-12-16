import { approvalKey } from './confirmation.js';
import type { ToolPreview } from './preview.js';

export const unexecutedAction = 'Action was not executed.';
export const unknownAction = 'Action outcome unknown. Check before retrying.';
export const completedAction = 'Action completed.';

export const renderReceipt = Symbol('action reply');

export function operationReceipt(output: unknown): string | undefined {
  if (!output || typeof output !== 'object' || !('status' in output)) return;
  switch (output.status) {
    case 'confirmation_required':
      return 'Confirmation required. No action taken.';
    case 'proposed':
      return 'Proposal prepared. No action taken.';
    case 'completed':
      return renderReceipt in output && typeof output[renderReceipt] === 'function'
        ? output[renderReceipt]()
        : completedAction;
  }
}

// Catalog operations reauthorize inside execute, so they signal at the actual write.
export const deferredStart = new WeakMap<object, { notify?: () => void }>();

// The approval is private to this invocation. A checkpoint must record
// the same key the business service will receive, before dispatch.
// This approval path validates the original and makes its own defensive copy.
export const receiptApprovals = new WeakSet<object>();
export const receiptKeys = new WeakMap<object, string>();
// A scoped catalog computes its preview inside the receipt check. Forward the
// same private review boundary without adding it to the host's tool context.
export const receiptReviews = new WeakMap<object, (preview: ToolPreview) => Promise<boolean>>();

/** A host consumes an exact, single-use approval and returns its business idempotency key. */
export function approvedAction<T extends object, R, I extends object = object>(
  consume: (input: T, invocation: I) => Promise<string | undefined>,
  run: (input: T, key: string, invocation: I) => Promise<R>,
) {
  const pending = new WeakMap<object, { input: string; key: string }>();
  const action = {
    approval: 'not_required' as const,
    async consume(input: T, invocation: I) {
      pending.delete(invocation);
      receiptKeys.delete(invocation);
      const snapshot = approvalKey(input);
      const approval = { ...invocation };
      const review = receiptReviews.get(invocation);
      if (review) receiptReviews.set(approval, review);
      const key = await consume(structuredClone(input), approval);
      const start = deferredStart.get(approval);
      if (start) deferredStart.set(invocation, start);
      if (typeof key !== 'string' || !key.trim()) return false;
      receiptKeys.set(invocation, key);
      pending.set(invocation, { input: snapshot, key });
      return true;
    },
    async execute(input: T, invocation: I) {
      const receipt = pending.get(invocation);
      pending.delete(invocation);
      receiptKeys.delete(invocation);
      if (!receipt || receipt.input !== approvalKey(input)) throw new Error('Operation not permitted');
      return run(input, receipt.key, invocation);
    },
  };
  receiptApprovals.add(action.consume);
  return action;
}
