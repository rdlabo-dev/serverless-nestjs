import type { AgentInput } from './transition.js';
import type { NoStartupOptions } from './settings.js';
import type { z } from 'zod';
import type { ExecutionConfig, InterruptDecision } from '../tools/confirmation.js';
import type { RunEvent } from '../conversation/events.js';
import type { NoTopLevelLimits } from '../usage/invocation.js';
import type { ExecutionOptions, RunOptions, ThreadOptions, ThreadRunOptions } from './request.js';
import type { Turn } from './turn.js';
export type TurnEvent<T = never> = RunEvent<Turn<T>>;
export interface StreamedTurn<T = never> {
  steer(message: string): boolean;
  cancel(): boolean;
  events: AsyncIterable<TurnEvent<T>>;
  result: Promise<Turn<T>>;
}
type Args<C, O> = object extends C ? [options?: O] : [options: O];
type Mode = ExecutionConfig | undefined;
type Runner<C, O, E extends Mode = undefined> = true extends (
  E extends { readonly checkpoints?: infer Enabled } ? Enabled : false
)
  ? TextRunner<C, O>
  : StructuredRunner<O> & TextRunner<C, O>;
interface StructuredRunner<O> {
  run<S extends z.ZodType>(message: AgentInput, options: O & { output: S }): Promise<Turn<z.output<S>>>;
  runStreamed<S extends z.ZodType>(message: AgentInput, options: O & { output: S }): StreamedTurn<z.output<S>>;
}
interface TextRunner<C, O> {
  /** Execute one turn. Inspect finishReason before using text. */
  run(message: AgentInput, ...args: Args<C, O & { output?: never }>): Promise<Turn>;
  /** Observe progress and await the same Turn as run(). */
  runStreamed(message: AgentInput, ...args: Args<C, O & { output?: never }>): StreamedTurn;
}
type ThreadMethods<C, O, E extends Mode> = { readonly id: string } & (E extends { interrupts: true }
  ? {
      resume(input: InterruptDecision, ...args: Args<C, O>): Promise<Turn>;
    }
  : {}) &
  (E extends { checkpoints: true }
    ? {
        recover(runId: string, ...args: Args<C, O>): Promise<Turn>;
        discard(
          runId: string,
          options?: Omit<O, 'context'> & { context?: never; limits?: never; calendar?: never; ephemeral?: never },
        ): Promise<boolean>;
      }
    : {});

export type Thread<C extends object = object, Name extends string = string, E extends Mode = undefined> = Runner<
  C,
  ThreadRunOptions<C, Name>,
  E
> &
  ThreadMethods<C, ThreadRunOptions<C, Name> & { output?: never }, E>;
export interface Agent<C extends object = object, Name extends string = string> extends Runner<C, RunOptions<C, Name>> {
  startThread(options?: ThreadOptions): Thread<C, Name>;
  resumeThread(threadId: string, options?: ThreadOptions): Thread<C, Name>;
}
type Scoped = { scope: readonly [string, ...string[]] };
/** A resumable operation must be bound to an owner on its first request. */
export type ScopedAgent<C extends object, Name extends string, E extends Mode = ExecutionConfig> = Runner<
  C & Scoped,
  RunOptions<C, Name> & Scoped,
  E
> & {
  startThread(options: ThreadOptions & Scoped): Thread<C, Name, E>;
  resumeThread(id: string, options: ThreadOptions & Scoped): Thread<C, Name, E>;
};
type ProtectedRun = NoStartupOptions &
  NoTopLevelLimits &
  Pick<ExecutionOptions, 'budget' | 'signal' | 'auth' | 'limits' | 'calendar' | 'ephemeral' | 'output'> & {
    scope?: never;
    context?: never;
    allowedTools?: never;
    permissions?: never;
  };
type Owner<P> = Omit<ThreadOptions, 'principal' | 'scope'> & { principal: P; scope?: never };
type ProtectedThreadRun = ProtectedRun & { principal?: never; threadId?: never };
export type AuthenticatedThread<E extends Mode = undefined> = Runner<object, ProtectedThreadRun, E> &
  ThreadMethods<object, ProtectedThreadRun & { output?: never }, E>;
export type AuthenticatedRunOptions<P> = ProtectedRun & { principal: P; threadId?: string | undefined };
export type AuthenticatedAgent<P, E extends Mode = undefined> = Runner<
  { principal: P },
  AuthenticatedRunOptions<P>,
  E
> & {
  startThread(options: Owner<P>): AuthenticatedThread<E>;
  resumeThread(threadId: string, options: Owner<P>): AuthenticatedThread<E>;
};
