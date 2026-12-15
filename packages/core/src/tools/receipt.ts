import { approvalKey } from './confirmation.js';

export const completedAction = 'Action completed.';

// Only a committed operation may be followed by a generated explanation.
export function operationReceipt(output: unknown) {
  if (!output || typeof output !== 'object' || !('status' in output)) return;
  switch (output.status) {
    case 'confirmation_required':
      return { executed: false, text: 'Confirmation required. No action taken.' };
    case 'proposed':
      return { executed: false, text: 'Proposal prepared. No action taken.' };
    case 'completed':
      return { executed: true, text: completedAction };
  }
}

// The approval is private to this invocation. A checkpoint must record
// the same key the business service will receive, before dispatch.
// This approval path validates the original and makes its own defensive copy.
export const receiptApprovals = new WeakSet<object>();
export const receiptKeys = new WeakMap<object, string>();

/** A host consumes an exact, single-use approval and returns its business idempotency key. */
export function approvedAction<T extends object, R, I extends object = object>(
  consume: (input: T, invocation: I) => Promise<string | undefined>,
  run: (input: T, key: string, invocation: I) => Promise<R>,
) {
  const pending = new WeakMap<object, { input: string; key: string }>();
  const action = {
    async approve(input: T, invocation: I) {
      pending.delete(invocation);
      receiptKeys.delete(invocation);
      const snapshot = approvalKey(input);
      const key = await consume(structuredClone(input), invocation);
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
  receiptApprovals.add(action.approve);
  return action;
}
