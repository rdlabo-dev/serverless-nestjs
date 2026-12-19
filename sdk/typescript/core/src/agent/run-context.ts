import type { Observer, StreamSignal } from '../types/events.js';
import { usageSummary } from '../usage/cost.js';
import { failureReason } from './turn.js';
import { BudgetDenied } from '../transport/http.js';
import { agentError, responseCode, type AgentErrorCode } from '../transport/errors.js';
import type { Control } from '../conversation/control.js';
import { Observation } from '../conversation/observation.js';
import type { ThreadState } from '../conversation/thread-state.js';
import type { ResolvedRequest } from './request.js';
import type { RunCommand } from './transition.js';
import type { RunResult } from '../types/result.js';

/** One attempt. Recovery carries the requested ID even on cancellation. Resume resolves it from a matching record. */
export class RunContext {
  readonly runId: string;
  readonly request: ResolvedRequest & { signal: AbortSignal };
  get signal() {
    return this.request.signal;
  }
  private originalId?: string;

  constructor(
    readonly threadId: string | null,
    readonly observation: Observation,
    request: ResolvedRequest,
    private readonly command: RunCommand,
    control?: Control,
  ) {
    if (command.kind === 'recover') this.originalId = command.runId;
    this.runId = observation.runId;
    this.request = { ...request, signal: request.signal ?? new AbortController().signal };
    observation.control = control;
    observation.ephemeral = request.ephemeral;
  }

  restoreIdentity(state?: ThreadState) {
    const { command } = this;
    if (command.kind === 'resume' && state?.interrupt?.interruptId === command.decision.interruptId)
      this.originalId = state.execution?.runId;
    this.observation.meter.runId = this.originalId ?? this.runId;
  }

  finish(result: RunResult): RunResult {
    const usage = { ...result.usage, entries: this.observation.meter.snapshot() };
    // Approval can dispatch a tool without starting a model ledger.
    const trace = result.trace.length ? result.trace : this.observation.trace();
    const run = { ...result, usage, trace, runId: this.originalId ?? this.runId };
    // A failed response, settlement or save must not erase a dispatched operation.
    const code = result.errorCode;
    const text = this.observation.receipt;
    if (!code || !text) return run;
    return { ...run, text, toResponse: () => agentError(code, text) };
  }
}

// Own the entire operation, including the durable write and lock release.
// Returning SSE headers does not end a run.
export async function observeRun(
  observer: Observer | undefined,
  signal: AbortSignal | undefined,
  work: (run: Observation) => Promise<RunResult>,
  stream?: (event: StreamSignal) => void,
): Promise<RunResult> {
  const run = new Observation(observer, stream);
  const { runId, startedAt } = run;
  run.notify({ type: 'run.started', runId, startedAt });
  let result: RunResult | undefined;
  let errorCode: AgentErrorCode | undefined;
  try {
    result = await work(run);
    errorCode = result.errorCode;
    return result;
  } catch (error) {
    errorCode = signal?.aborted
      ? 'cancelled'
      : error instanceof BudgetDenied
        ? responseCode(error.response)
        : 'internal_error';
    throw error;
  } finally {
    const status = result?.finishReason ?? failureReason(errorCode ?? 'internal_error');
    const { totalTokens } = usageSummary(result?.usage ?? { totalTokens: run.tokens, entries: run.meter.snapshot() });
    const end = run.notify({
      type: 'run.completed',
      runId,
      startedAt,
      status,
      ...(errorCode && { errorCode }),
      durationMs: run.elapsed(),
      totalTokens,
    });
    stream?.(end);
  }
}
