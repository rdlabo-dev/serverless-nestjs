import { preserveEvidence } from '../context/live-evidence.js';
import { runtime } from './runtime.js';
import { Restriction, type Runtime } from './abi.js';
import policy from './policy.js';
import type { liveHistory } from '../context/live-history.js';
import type { usageLedger } from '../usage/accounting.js';
import { discardedCalls } from '../providers/inference.js';
import type { Inference } from '../types/provider.js';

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
export function restrictInference(
  core: Runtime,
  result: Inference,
  allowed: readonly string[],
  maximum: number = policy.defaultParallelReads,
) {
  if (result.status === 'unavailable') return result;
  const calls = result.status === 'calls' ? result.calls : [];
  const restriction = core.restrict(
    result.status === 'answer',
    calls.length,
    maximum,
    calls.every(call => !call.providerExecuted && allowed.includes(call.name)),
  );
  if (restriction === Restriction.Allow) return result as Extract<Inference, { status: 'calls' }>;
  const rejection =
    restriction === Restriction.Multiple
      ? ('multiple_calls' as const)
      : restriction === Restriction.Unavailable
        ? ('unavailable' as const)
        : undefined;
  const rejected = {
    status: 'calls' as const,
    calls: [],
    tokens: result.tokens,
    ...(rejection && { rejection }),
  };
  if (calls.length) discardedCalls.set(rejected, calls);
  return rejected;
}

// A single generation policy for managed turns, structured proposals and
// evidence drafts. Adapters retain their protocol and usage extraction.
export function turnGeneration(options: {
  core: Runtime;
  steps: number;
  maxRetries?: number;
  ledger: ReturnType<typeof usageLedger>;
  live: ReturnType<typeof liveHistory>;
  limits: ReadonlyMap<string, number>;
  signal?: AbortSignal;
}) {
  const { steps, ledger, live, limits, signal } = options;
  const gate = generationGate(steps, ledger.canStart, signal, options.maxRetries, options.core);
  return {
    core: options.core,
    get remaining() {
      return gate.remaining;
    },
    async run(
      request: { model: string; messages: unknown[]; system?: string; replaySafe?: boolean },
      infer: () => Promise<Inference>,
    ) {
      const { messages, model, system, replaySafe } = request;
      const restore = preserveEvidence(messages);
      const result = await gate
        .run(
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
        )
        .finally(restore);
      // Each local read in a parallel proposal must pass its own review.
      if (result.status === 'calls' && result.calls.length > 1)
        ledger.observation.expectReviews(result.calls.filter(call => !call.providerExecuted).length);
      return result;
    },
  };
}

export function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  });
}

// Per turn, default to one recovery at the inference boundary. Never wrap a tool,
// a reviewer, or the whole turn in a retry. Both attempts consume work.
export function generationGate(
  steps: number,
  canStart: () => boolean,
  signal?: AbortSignal,
  retries = 1,
  core = runtime().core,
) {
  core.budget(steps, retries);
  const allowed = () => core.remaining() > 0 && !signal?.aborted && canStart();
  return {
    get remaining() {
      return core.remaining();
    },
    async run(infer: () => Promise<Inference>, shrink: () => boolean, replaySafe = true): Promise<Inference> {
      let result: Inference = { status: 'unavailable', tokens: 0 };
      let retry = false;
      while (core.admit(retry, allowed())) {
        result = await infer();
        if (result.status !== 'unavailable') return result;
        const { reason, retryAfterMs } = result;
        const delay = core.recover(
          replaySafe,
          policy.failures.findIndex(name => name === reason),
          retryAfterMs != null,
          typeof retryAfterMs === 'number' ? retryAfterMs : NaN,
        );
        if (delay === -2 || !allowed()) return result;
        if (delay === -1) {
          if (!shrink()) return result;
        } else if (delay) await wait(delay, signal);
        retry = true;
      }
      return result;
    },
  };
}
