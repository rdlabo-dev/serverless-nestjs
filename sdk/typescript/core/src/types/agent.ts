import type { AgentInput } from './input.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { ModelSchema } from '../schema.js';
import type { ExecutionConfig, InterruptDecision } from './approval.js';
import type { StreamEvent } from './events.js';
import type { RunOptions, ThreadOptions, ThreadRunOptions } from '../agent/request.js';
import type { Projection, RunResult } from './result.js';
type Identified<T, I> = RunResult<T> & { threadId: I };
/** A streamed progress update or the final run.completed event carrying the result. */
export type RunEvent<T = never, I extends Id = Id> = StreamEvent<Identified<T, I>>;
/** A running turn with optional progress events, controls and an independently awaitable result. */
export interface StreamedRun<T = never, I extends Id = Id> {
  /** Consume the events as an HTTP stream. For structured output, serialize only fields the client may see. */
  toResponse<B>(...args: [T] extends [never] ? [] : [Projection<T, B>]): Promise<Response>;
  /** Queue a correction for this turn. Returns false if the run can no longer accept changes. */
  steer(message: string): boolean;
  /** Request cancellation of pending work. Completed writes remain in effect. */
  cancel(): boolean;
  /** Iterate once for progress and the final result. Calling toResponse also consumes this stream. */
  events: AsyncIterable<RunEvent<T, I>>;
  /** Wait for the final result even if you skip the event stream. */
  result: Promise<Identified<T, I>>;
}
type Args<C, O> = object extends C ? [options?: O] : [options: O];
type Mode = ExecutionConfig | undefined;
type Ledger<E> = E extends { checkpoints: true }
  ? { budget?: import('../agent/request.js').BudgetOptions }
  : E extends { interrupts: true }
    ? {
        budget?:
          import('../agent/request.js').BudgetOptions | { approval: import('../usage/policy.js').ApprovalBudget };
      }
    : unknown;
type Id = string | null;
type Runner<C, O, E extends Mode = undefined> = RunMethods<C, O & { threadId?: string | undefined }, E, string> &
  (null extends O[keyof O & 'threadId']
    ? RunMethods<never, O & { threadId: null }, E, null> & RunMethods<never, O, E, Id>
    : unknown);
type RunMethods<C, O, E extends Mode, I extends Id> = true extends (
  E extends { readonly checkpoints?: infer Enabled } ? Enabled : false
)
  ? TextRunner<C, O, I>
  : StructuredRunner<Omit<O, 'output'>, I> & TextRunner<C, O, I>;
interface StructuredRunner<O, I extends Id> {
  /** Run a turn with an output schema. Read output only when finishReason is completed. */
  run: <S extends ModelSchema>(
    message: AgentInput | Request,
    options: O & { output: S },
  ) => Promise<Identified<StandardSchemaV1.InferOutput<S>, I>>;
  /** Start a turn and follow progress while waiting for the validated output or a stop reason. */
  runStreamed: <S extends ModelSchema>(
    message: AgentInput | Request,
    options: O & { output: S },
  ) => StreamedRun<StandardSchemaV1.InferOutput<S>, I>;
}
interface TextRunner<C, O, I extends Id> {
  /** Run one turn and inspect finishReason before displaying the reply or requesting approval. */
  run: (message: AgentInput | Request, ...args: Args<C, O>) => Promise<Identified<never, I>>;
  /** Start a turn immediately and return controls for progress, corrections and cancellation. */
  runStreamed: (message: AgentInput | Request, ...args: Args<C, O>) => StreamedRun<never, I>;
}
type ThreadMethods<C, O, E extends Mode> = { readonly id: string } & (E extends { interrupts: true }
  ? {
      /** With interrupts enabled, submit the user's decision for a pending action. */
      resume: (input: InterruptDecision, ...args: Args<C, O>) => Promise<Identified<never, string>>;
    }
  : unknown) &
  (E extends { checkpoints: true }
    ? {
        /** With checkpoints enabled, continue a run by ID or check the outcome of a claimed write. */
        recover: (runId: string, ...args: Args<C, O>) => Promise<Identified<never, string>>;
        /** With checkpoints enabled, discard a read checkpoint. Returns false if removal is unsafe. */
        discard(
          runId: string,
          ...args: Args<
            C,
            O & {
              instructions?: never;
              onEvent?: never;
              limits?: never;
              calendar?: never;
              ephemeral?: never;
            }
          >
        ): Promise<boolean>;
      }
    : unknown);

/** A conversation handle that keeps the same ID and owner scope across turns. */
export type Thread<C extends object = object, E extends Mode = undefined> = Runner<
  C,
  ThreadRunOptions<C> & Ledger<E>,
  E
> &
  ThreadMethods<C, ThreadRunOptions<C> & Ledger<E>, E>;
type Http<C, O> = {
  /** Handle a POST request and return JSON or a stream of server-sent events based on the Accept header. */
  handle(request: Request, ...args: Args<C, O>): Promise<Response>;
};
/** Run individual turns, handle HTTP requests or continue a conversation through a thread. */
export type Agent<C extends object = object> = Runner<C, RunOptions<C>> &
  Http<C, RunOptions<C>> & {
    /** Create a handle for a new conversation and reuse it for subsequent turns. */
    startThread: (options?: ThreadOptions) => Thread<C>;
    /** Open an existing conversation by ID under the same owner scope used to start it. */
    resumeThread: (threadId: string, options?: ThreadOptions) => Thread<C>;
  };
type Scoped = { scope: readonly [string, ...string[]] };
/** A resumable operation must be bound to an owner on its first request. */
export type ScopedAgent<C extends object, E extends Mode = ExecutionConfig> = Runner<
  C & Scoped,
  RunOptions<C> & Scoped & Ledger<E> & (E extends undefined ? unknown : { threadId?: string | undefined }),
  E
> &
  Http<C & Scoped, RunOptions<C> & Scoped & Ledger<E> & (E extends undefined ? unknown : { threadId?: string })> & {
    /** Create a handle for a new conversation and reuse it for subsequent turns. */
    startThread: (options: ThreadOptions & Scoped) => Thread<C, E>;
    /** Open an existing conversation by ID under the same owner scope used to start it. */
    resumeThread: (id: string, options: ThreadOptions & Scoped) => Thread<C, E>;
  };
