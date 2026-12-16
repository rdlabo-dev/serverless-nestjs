import policy from './policy.js';
import type { liveHistory } from '../context/live-history.js';
import type { usageLedger } from '../usage/accounting.js';
import type { Inference } from './turn.js';

// An explicit cap always includes retries and drafts. The structured
// default leaves one additional generation for composing a terminal reply.
export const defaultReadSteps = 5;
export function turnLimits(mode: 'managed' | 'structured', configured?: number, requested?: number) {
  const maxSteps = requested === undefined ? configured : Math.min(configured ?? Infinity, requested);
  const steps = maxSteps ?? (mode === 'managed' ? 4 : 2);
  if (!Number.isSafeInteger(steps) || steps < 1) throw new RangeError('Expected a positive step limit');
  return { steps, generations: maxSteps ?? (mode === 'structured' ? steps + 1 : steps) };
}

// The turn loop checks read-only eligibility before dispatch.
export function restrictInference(result: Inference, allowed: readonly string[], maximum = 1) {
  if (result.status === 'unavailable') return result;
  if (
    result.status === 'calls' &&
    result.calls.length > 0 &&
    result.calls.length <= maximum &&
    result.calls.every((call) => !call.providerExecuted && allowed.includes(call.name))
  )
    return result;
  if (result.status === 'calls' && !result.calls.length) return result;
  const rejection =
    result.status === 'calls'
      ? result.calls.length > maximum
        ? ('multiple_calls' as const)
        : ('unavailable' as const)
      : undefined;
  return { status: 'calls' as const, calls: [], tokens: result.tokens, ...(rejection && { rejection }) };
}

// A single generation policy for managed turns, structured proposals and
// evidence drafts. Adapters retain their protocol and usage extraction.
export function turnGeneration(options: {
  steps: number;
  maxRetries?: number;
  ledger: ReturnType<typeof usageLedger>;
  live: ReturnType<typeof liveHistory>;
  limits: ReadonlyMap<string, number>;
  signal?: AbortSignal;
}) {
  const { steps, ledger, live, limits, signal } = options;
  const gate = generationGate(steps, ledger.canStart, signal, options.maxRetries);
  return {
    get remaining() {
      return gate.remaining;
    },
    async run(
      request: { model: string; messages: unknown[]; system?: string; replaySafe?: boolean },
      infer: () => Promise<Inference>,
    ) {
      const { messages, model, system, replaySafe } = request;
      const result = await gate.run(
        async () => {
          if (!live.fit(messages, limits.get(model), system)) return { status: 'unavailable', tokens: 0 };
          return ledger.observation.stage<Inference>('generate', signal, async () => {
            if (signal?.aborted) return { status: 'unavailable', tokens: 0 };
            ledger.observation.journal?.checkAttachments();
            return infer();
          });
        },
        () => live.shrink(messages),
        replaySafe,
      );
      // Each local read in a parallel proposal must pass its own review.
      if (result.status === 'calls' && result.calls.length > 1)
        ledger.observation.expectReviews(result.calls.filter((call) => !call.providerExecuted).length);
      return result;
    },
  };
}

export function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  });
}

// Per turn, default to one recovery at the inference boundary. Never wrap a tool,
// a reviewer, or the whole turn in a retry. Both attempts consume work.
export function generationGate(steps: number, canStart: () => boolean, signal?: AbortSignal, retries = 1) {
  function admitted() {
    return steps > 0 && !signal?.aborted && canStart();
  }
  return {
    get remaining() {
      return steps;
    },
    async run(infer: () => Promise<Inference>, shrink: () => boolean, replaySafe = true): Promise<Inference> {
      if (!admitted()) return { status: 'unavailable', tokens: 0 };
      steps--;
      let result = await infer();
      while (result.status === 'unavailable' && result.reason && replaySafe && retries > 0 && admitted()) {
        if (typeof result.reason !== 'string' || !Object.hasOwn(policy.retry, result.reason)) return result;
        const rule = policy.retry[result.reason][result.retryAfterMs == null ? 'none' : 'present'];
        if (rule === 'stop') return result;
        if (rule === 'shrink') {
          if (!shrink()) return result;
        } else {
          const delay = rule === 'wait' ? result.retryAfterMs : rule.delay;
          if (delay === undefined || !Number.isSafeInteger(delay) || delay < 0 || delay > policy.maxDelay) return result;
          if (delay) await wait(delay, signal);
        }
        if (!admitted()) return result;
        retries--;
        steps--;
        result = await infer();
      }
      return result;
    },
  };
}
