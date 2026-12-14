// Observers are best-effort, including when an async sink fails after dispatch.
export function observe<A extends unknown[]>(listener: ((...args: A) => unknown) | undefined, ...args: A) {
  if (!listener) return;
  try {
    void Promise.resolve(listener(...args)).catch(() => {});
  } catch {
    // Observers never control execution.
  }
}
