import { agentError } from '../transport/errors.js';
import type { Control } from '../conversation/control.js';
import type { Observation } from '../conversation/observation.js';
import type { ThreadState } from '../conversation/thread-store.js';
import type { ResolvedRequest } from './request.js';
import type { RunCommand } from './transition.js';
import type { RunResult } from './turn.js';

/** One attempt. Recovery carries the requested ID even on cancellation. Resume resolves it from a matching record. */
export class RunContext {
  readonly runId: string;
  readonly request: ResolvedRequest & { signal: AbortSignal };
  get signal() { return this.request.signal; }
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
    observation.limits = request.limits;
    observation.control = control;
    observation.ephemeral = request.ephemeral?.message;
    observation.visibleFields = request.ephemeral?.fields;
    observation.maxParallelReads = request.limits?.maxParallelReads;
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
