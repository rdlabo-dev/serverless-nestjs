import { delegatedProposals } from '../tools/confirmation.js';
import { dispatches } from '../agent/delegation.js';
import { Meter } from '../usage/records.js';
import { observe } from '../observe.js';
import { precedingReads } from '../loop/parallel.js';
import { writeBoundary } from '../tools/confirmation.js';
import type { Journal } from './checkpoint.js';
import type { Sample, TraceEntry } from '../usage/accounting.js';
import type { Tier } from '../routing/route-model.js';
import { toolOutcomes, type ToolCall } from '../tools/arguments.js';

import type { EventBody, EventMetadata, Observer, ProgressEvent, StageStatus, Step, ToolStatus, TraceTiming } from './event-types.js';
import type { ThreadProgress } from './events.js';
function clock() {
  const start = performance.now();
  return () => Math.max(0, performance.now() - start);
}

export class Observation {
  titles?: ReadonlyMap<string, string>;
  readonly runId = crypto.randomUUID();
  readonly meter = new Meter(this.runId, entry => {
    this.owner?.meter.include(entry);
    this.notify({ type: 'usage.recorded', runId: this.runId, entry });
  });
  limits?: import('../usage/invocation.js').InvocationLimits;
  private delegated = 0;
  canSpend = () => !this.budgetStopped;
  chargeChild?: (sample: Sample) => void;
  admitChild() {
    return !this.owner && this.delegated++ < 3 && this.canSpend();
  }
  private eventSequence = 0;
  readonly startedAt = Date.now();
  readonly elapsed = clock();
  private sequence = 0;
  private parent?: number;
  private active?: { step: Step; stage: Sample['stage']; elapsed: () => number };
  private target?: { remaining: number; sample: Sample; entry: Sample & TraceTiming };
  private review?: { step: Step; entry: TraceTiming };
  readonly entries: TraceEntry[] = [];
  trace(): TraceEntry[] {
    return this.entries.map(entry => ({ ...entry }));
  }
  ephemeral?: { role: 'user'; content: string };
  calendar?: Required<import('../tools/calendar.js').CalendarOptions>;
  maxParallelReads?: number;
  journal?: Journal;
  interrupts = false;
  requireApproval = false;
  reviewPreview?: import('../tools/confirmation.js').ExecutionConfig['reviewPreview'];
  // The previous turn's durable resolution is evidence, never a receipt
  // for the current run. Do not copy the interrupt ID, arguments or results.
  previousApproval?: 'completed' | 'declined';
  get approvalEvidence() {
    if (!this.previousApproval) return;
    return JSON.stringify({ previousApproval: { status: this.previousApproval, pending: false } });
  }
  receipt?: string;
  control?: import('./control.js').Control;
  tokens = 0;
  budgetStopped = false;
  reauthorize?: () => Promise<void>;
  admitTool?: (name: string) => boolean | Promise<boolean>;
  rejected = (reason: import('./event-types.js').Rejection) =>
    this.notify({
      type: 'tool.rejected',
      runId: this.runId,
      reason: reason === 'review_rejected' && this.budgetStopped ? 'budget_exceeded' : reason,
    });
  // A host may render a domain reply even when execution failed.
  failure?: 'unavailable' | 'cancelled' | 'budget_exceeded' | 'exhausted';
  maxStepsReached = false;
  constructor(
    private readonly observer?: Observer,
    private readonly stream?: (event: ThreadProgress) => void,
    readonly owner?: Observation,
  ) {
    this.admitTool = owner?.admitTool;
  }
  get canStreamDelta() {
    return this.stream !== undefined;
  }
  delta(text: string) {
    if (!text || !this.stream) return;
    this.stream(
      Object.freeze({
        type: 'text.delta' as const,
        text,
        runId: this.runId,
        rootRunId: this.owner?.runId ?? this.runId,
        ...(this.owner && { parentRunId: this.owner.runId }),
        sequence: ++this.eventSequence,
        timestamp: Date.now(),
      }),
    );
  }
  notify<T extends EventBody>(event: T): T & EventMetadata {
    const stamped = {
      ...event,
      runId: this.runId,
      rootRunId: this.owner?.runId ?? this.runId,
      ...(this.owner && { parentRunId: this.owner.runId }),
      sequence: ++this.eventSequence,
      timestamp: event.type === 'run.started' ? this.startedAt : Date.now(),
    };
    Object.freeze(stamped);
    observe(this.observer, stamped);
    if (this.owner && this.owner.observer !== this.observer) observe(this.owner.observer, stamped);
    return stamped;
  }
  streamStart(threadId: string | null) {
    return Object.freeze({
      type: 'run.started' as const, threadId, runId: this.runId, rootRunId: this.runId,
      sequence: 1, timestamp: this.startedAt,
    });
  }
  private publish(event: ProgressEvent) {
    const stamped = this.notify(event);
    this.stream?.(stamped);
  }
  private step(): Step {
    return {
      runId: this.runId,
      stepId: ++this.sequence,
      startedAt: Date.now(),
      ...(this.parent && { parentStepId: this.parent }),
    };
  }
  route(difficulty: Tier, selected: Tier, confidence?: number) {
    const step = this.step();
    this.entries.push({
      ...step,
      stage: 'route',
      difficulty,
      selected,
      confidence,
      status: 'completed',
      durationMs: 0,
    });
    this.publish({ ...step, type: 'route.selected', difficulty, selected });
  }
  instant(): TraceTiming {
    return { ...this.step(), durationMs: 0, status: 'completed' };
  }
  // Complete unmetered failures before settlement snapshots the trace.
  async stage<T>(stage: Sample['stage'], signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    this.start(stage);
    try {
      return await work();
    } finally {
      if (this.active) {
        this.stop(signal?.aborted ? 'cancelled' : 'failed');
      }
    }
  }
  private start(stage: Sample['stage']) {
    this.stop('failed');
    const step = this.step();
    this.active = { step, stage, elapsed: clock() };
    this.publish({ ...step, type: 'stage.started', stage });
  }
  private stop(status: 'failed' | 'cancelled') {
    if (this.active) this.record({ stage: this.active.stage, tokens: 0 }, status);
  }
  record(sample: Sample, status: StageStatus = sample.failure ? 'failed' : 'completed') {
    const { stage, tokens, model } = sample;
    if (this.active?.stage !== stage) this.start(stage);
    const { step, elapsed } = this.active!;
    this.active = undefined;
    this.tokens += tokens;
    const timing = { ...step, durationMs: elapsed(), status };
    const entry = { ...sample, ...timing };
    this.entries.push(entry);
    if (stage === 'generate' || stage === 'compact') this.target = { sample, entry, remaining: 1 };
    if (stage === 'review') this.review = { step, entry };
    this.publish({ ...timing, type: 'stage.completed', stage, tokens, ...(typeof model === 'string' && { model }) });
  }
  expectReviews(count: number) {
    if (this.target && count > 1) this.target.remaining = count;
  }
  reviewed(verdict?: Sample['verdict']) {
    if (!this.target || !this.review) return;
    const { sample, entry } = this.target;
    if (this.review.entry.status !== 'completed') verdict = undefined;
    // A partial approval must never count as a successful generation.
    this.target.remaining--;
    const complete = verdict !== 'accept' || this.target.remaining === 0;
    if (complete && verdict) {
      sample.verdict = verdict;
      entry.verdict = verdict;
    }
    this.review.entry.targetStepId = entry.stepId;
    this.publish({
      ...this.review.step,
      type: 'review.completed',
      targetStepId: entry.stepId,
      verdict: verdict ?? 'unavailable',
    });
    this.review = undefined;
    if (complete) this.target = undefined;
  }
  instrument<C, R, T extends { execute(call: ToolCall, ctx: C): Promise<R> }>(
    tool: T,
    signal: AbortSignal | undefined,
    onSuccess?: (call: ToolCall, value: unknown) => void,
  ): T {
    // Both live and restored reads advance the turn. Only live reads produce new evidence.
    return {
      ...tool,
      execute: async (call: ToolCall, ctx: C) => {
        const value = await this.dispatch(call, signal, () => tool.execute(call, ctx));
        if (value !== undefined) onSuccess?.(call, value);
        return value;
      },
    };
  }
  async dispatch<R>(call: ToolCall, signal: AbortSignal | undefined, execute: () => Promise<R>) {
    const { name } = call;
    const title = this.titles?.get(name);
    const label = title ? { name, title } : { name };
    const step = this.step(),
      elapsed = clock();
    const entry: TraceEntry = { ...step, stage: 'tool', name, durationMs: 0, status: 'failed' };
    this.entries.push(entry);
    const parent = this.parent;
    const before = precedingReads(call);
    if (!before) this.parent = step.stepId;
    const end = (status: ToolStatus, receipt?: string) => {
      if (!toolOutcomes.delete(call)) return;
      entry.durationMs = elapsed();
      entry.status = status;
      if (receipt) this.receipt = receipt;
      this.publish({ ...step, type: 'tool.completed', durationMs: entry.durationMs, ...label, status });
    };
    toolOutcomes.set(call, { end, interrupts: this.interrupts, requireApproval: this.requireApproval, reviewPreview: this.reviewPreview, reauthorize: this.reauthorize });
    try {
      this.publish({ ...step, type: 'tool.started', ...label });
      signal?.throwIfAborted();
      const journal = this.journal;
      if (journal) {
        journal.checkAttachments();
        const prior = journal.lookup(call);
        if (prior) {
          if (this.reauthorize) await this.reauthorize();
          signal?.throwIfAborted();
          end('completed');
          return structuredClone(prior.result) as R;
        }
        if (journal.policy.writes.has(name)) {
          let claimed: string | undefined;
          writeBoundary.set(call, {
            expiresAt: journal.row.expiresAt,
            release: () => journal.release(claimed),
            claim: async key => (claimed = await journal.claim(name, this.tokens, key)),
            complete: () => journal.complete(this.tokens),
          });
        }
      }
      if ((this.owner && !this.canSpend()) || (this.admitTool && !(await this.admitTool(name)))) {
        this.budgetStopped = true;
        end('rejected');
        return undefined;
      }
      if (this.reauthorize) await this.reauthorize();
      this.meter.tool(name);
      signal?.throwIfAborted();
      if (this.owner) delegatedProposals.add(call);
      if (signal) dispatches.set(call, { parent: this, signal });
      const value = await execute();
      if (before) await before();
      if (journal) await journal.read(call, value, this.tokens);
      end(value === undefined ? (signal?.aborted ? 'cancelled' : 'rejected') : 'completed');
      return value;
    } finally {
      end(signal?.aborted ? 'cancelled' : 'failed');
      dispatches.delete(call);
      writeBoundary.delete(call);
      if (!before) this.parent = parent;
    }
  }
}
