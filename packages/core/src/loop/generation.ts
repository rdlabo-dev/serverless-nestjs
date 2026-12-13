import type { liveHistory } from '../context/live-history.js';
import type { usageLedger } from '../usage/accounting.js';
import type { Inference } from './turn.js';

// An explicit cap always includes retries and drafts. The structured
// default leaves one additional generation for composing a terminal reply.
export function turnLimits(mode: 'managed' | 'structured', maxSteps?: number) {
  const steps = maxSteps ?? (mode === 'managed' ? 4 : 2);
  if (!Number.isSafeInteger(steps) || steps < 1) throw new RangeError('Expected a positive step limit');
  return { steps, generations: maxSteps ?? (mode === 'structured' ? steps + 1 : steps) };
}

// A restricted pass accepts exactly one local call, never a provider result.
export function restrictInference(result: Inference, allowed: readonly string[]) {
  if (result.status === 'unavailable') return result;
  if (result.status === 'calls' && result.calls.length === 1) {
    const call = result.calls[0]!;
    if (!call.providerExecuted && allowed.includes(call.name)) return result;
  }
  return { status: 'calls' as const, calls: [], tokens: result.tokens };
}

// A single generation policy for managed turns, structured proposals and
// evidence drafts. Adapters retain their protocol and usage extraction.
export function turnGeneration(options: {
  steps: number;
  ledger: ReturnType<typeof usageLedger>;
  live: ReturnType<typeof liveHistory>;
  limits: ReadonlyMap<string, number>;
  signal?: AbortSignal;
  emit?: (event: { type: 'stage.started'; stage: 'generate' }) => void;
}) {
  const { steps, ledger, live, limits, signal, emit } = options;
  const gate = generationGate(steps, ledger.canStart, signal);
  return {
    get remaining() {
      return gate.remaining;
    },
    run(
      request: { model: string; messages: unknown[]; system?: string; replaySafe?: boolean },
      infer: () => Promise<Inference>,
    ) {
      const { messages, model, system, replaySafe } = request;
      return gate.run(
        async () => {
          if (!live.fit(messages, limits.get(model), system)) return { status: 'unavailable', tokens: 0 };
          emit?.({ type: 'stage.started', stage: 'generate' });
          if (signal?.aborted) return { status: 'unavailable', tokens: 0 };
          return infer();
        },
        () => live.shrink(messages),
        replaySafe,
      );
    },
  };
}

function wait(ms: number, signal?: AbortSignal) {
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

// Per turn, allow one recovery at the inference boundary. Never wrap a tool,
// a reviewer, or the whole turn in a retry. Both attempts consume work.
export function generationGate(steps: number, canStart: () => boolean, signal?: AbortSignal) {
  let recovered = false;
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
      const result = await infer();
      if (result.status !== 'unavailable' || !result.reason || !replaySafe || recovered || !admitted()) return result;
      switch (result.reason) {
        case 'context_length_exceeded':
          if (!shrink()) return result;
          break;
        case 'rate_limit':
        case 'transient': {
          const delay = result.retryAfterMs ?? (result.reason === 'transient' ? 100 : undefined);
          if (delay === undefined || !Number.isSafeInteger(delay) || delay < 0 || delay > 1000) return result;
          if (delay) await wait(delay, signal);
          break;
        }
        default:
          return result;
      }
      if (!admitted()) return result;
      recovered = true;
      steps--;
      return infer();
    },
  };
}
