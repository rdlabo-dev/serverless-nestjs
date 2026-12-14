/** A host consumes an exact, single-use approval and returns its business idempotency key. */
export function approvedAction<T extends object, R, I extends object = object>(
  consume: (input: T, invocation: I) => Promise<string | undefined>,
  run: (input: T, key: string, invocation: I) => Promise<R>,
) {
  const pending = new WeakMap<object, { input: string; key: string }>();
  return {
    async approve(input: T, invocation: I) {
      pending.delete(invocation);
      const snapshot = JSON.stringify(input);
      const key = await consume(structuredClone(input), invocation);
      if (typeof key !== 'string' || !key.trim()) return false;
      pending.set(invocation, { input: snapshot, key });
      return true;
    },
    async execute(input: T, invocation: I) {
      const receipt = pending.get(invocation);
      pending.delete(invocation);
      if (!receipt || receipt.input !== JSON.stringify(input)) throw new Error('Operation not permitted');
      return run(input, receipt.key, invocation);
    },
  };
}
