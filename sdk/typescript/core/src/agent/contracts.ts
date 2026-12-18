import type { AgentInput } from './input.js';
import type { NoStartupOptions } from './settings.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { ModelSchema } from '../schema.js';
import type { ExecutionConfig, InterruptDecision } from '../tools/confirmation.js';
import type { StreamEvent } from '../conversation/events.js';
import type { NoTopLevelLimits } from '../usage/invocation.js';
import type { ExecutionOptions, RunOptions, ThreadOptions, ThreadRunOptions } from './request.js';
import type { Projection, RunResult } from './result.js';
type Identified<T, I> = RunResult<T> & { threadId: I };
export type RunEvent<T = never, I extends Id = Id> = StreamEvent<Identified<T, I>>;
export interface StreamedRun<T = never, I extends Id = Id> {
  toResponse<B>(...args: [T] extends [never] ? [] : [Projection<T, B>]): Promise<Response>;
  steer(message: string): boolean;
  cancel(): boolean;
  events: AsyncIterable<RunEvent<T, I>>;
  result: Promise<Identified<T, I>>;
}
type Args<C, O> = object extends C ? [options?: O] : [options: O];
type Mode = ExecutionConfig | undefined;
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
  run: <S extends ModelSchema>(
    message: AgentInput | Request,
    options: O & { output: S },
  ) => Promise<Identified<StandardSchemaV1.InferOutput<S>, I>>;
  runStreamed: <S extends ModelSchema>(
    message: AgentInput | Request,
    options: O & { output: S },
  ) => StreamedRun<StandardSchemaV1.InferOutput<S>, I>;
}
interface TextRunner<C, O, I extends Id> {
  run: (message: AgentInput | Request, ...args: Args<C, O>) => Promise<Identified<never, I>>;
  runStreamed: (message: AgentInput | Request, ...args: Args<C, O>) => StreamedRun<never, I>;
}
type ThreadMethods<C, O, E extends Mode> = { readonly id: string } & (E extends { interrupts: true }
  ? {
      resume: (input: InterruptDecision, ...args: Args<C, O>) => Promise<Identified<never, string>>;
    }
  : unknown) &
  (E extends { checkpoints: true }
    ? {
        recover: (runId: string, ...args: Args<C, O>) => Promise<Identified<never, string>>;
        discard(
          runId: string,
          options?: Omit<O, 'context'> & {
            context?: never;
            limits?: never;
            calendar?: never;
            ephemeral?: never;
          },
        ): Promise<boolean>;
      }
    : unknown);

export type Thread<C extends object = object, Name extends string = string, E extends Mode = undefined> = Runner<
  C,
  ThreadRunOptions<C, Name>,
  E
> &
  ThreadMethods<C, ThreadRunOptions<C, Name>, E>;
type Http<C, O> = { handle(request: Request, ...args: Args<C, O>): Promise<Response> };
export type Agent<C extends object = object, Name extends string = string> = Runner<C, RunOptions<C, Name>> &
  Http<C, RunOptions<C, Name>> & {
    startThread: (options?: ThreadOptions) => Thread<C, Name>;
    resumeThread: (threadId: string, options?: ThreadOptions) => Thread<C, Name>;
  };
type Scoped = { scope: readonly [string, ...string[]] };
/** A resumable operation must be bound to an owner on its first request. */
export type ScopedAgent<C extends object, Name extends string, E extends Mode = ExecutionConfig> = Runner<
  C & Scoped,
  RunOptions<C, Name> & Scoped & (E extends undefined ? unknown : { threadId?: string | undefined }),
  E
> &
  Http<C & Scoped, RunOptions<C, Name> & Scoped & (E extends undefined ? unknown : { threadId?: string })> & {
    startThread: (options: ThreadOptions & Scoped) => Thread<C, Name, E>;
    resumeThread: (id: string, options: ThreadOptions & Scoped) => Thread<C, Name, E>;
  };
type ProtectedRun = NoStartupOptions &
  NoTopLevelLimits &
  Pick<ExecutionOptions, 'budget' | 'signal' | 'auth' | 'limits' | 'calendar' | 'ephemeral'> & {
    output?: never;
    scope?: never;
    context?: never;
    allowedTools?: never;
    permissions?: never;
  };
type Owner<P> = Omit<ThreadOptions, 'principal' | 'scope'> & { principal: P; scope?: never };
type ProtectedThreadRun = ProtectedRun & { principal?: never; threadId?: never };
export type AuthenticatedThread<E extends Mode = undefined> = Runner<object, ProtectedThreadRun, E> &
  ThreadMethods<object, ProtectedThreadRun, E>;
export type AuthenticatedRunOptions<P> = ProtectedRun & {
  principal: P;
  threadId?: string | null | undefined;
};
export type AuthenticatedAgent<P, E extends Mode = undefined> = Runner<
  { principal: P },
  AuthenticatedRunOptions<P> & (E extends undefined ? unknown : { threadId?: string | undefined }),
  E
> &
  Http<{ principal: P }, AuthenticatedRunOptions<P> & (E extends undefined ? unknown : { threadId?: string })> & {
    startThread: (options: Owner<P>) => AuthenticatedThread<E>;
    resumeThread: (threadId: string, options: Owner<P>) => AuthenticatedThread<E>;
  };
