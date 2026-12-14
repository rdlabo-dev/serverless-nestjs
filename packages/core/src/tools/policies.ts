import type { ToolPolicies } from '../request/options.js';
import { portableRead, type PortableRead } from './registry.js';
import { checkNoPermissions, type SdkOptions } from './contract.js';
import type { ModelMessage, Tool, ToolExecutionOptions } from 'ai';
import type { z } from 'zod';
import { defineTerminalTool, type ToolContext } from './terminal.js';
import { bindSchema } from './calendar-schema.js';
import type { CalendarOptions } from './calendar.js';
import { fromAiSdkTool, toolProgress } from '../providers/ai-sdk/tool.js';
import { bindReads, type ScopedRead, type BoundRead } from './scoped-reads.js';
import { fromEvidence, Evidence } from './evidence.js';

export class DraftRead<C extends object> {
  constructor(
    readonly source: PortableRead<C, object>,
    readonly instructions: string,
    readonly includeQuestion?: boolean,
  ) {}
}

/** Draft a screen reply from a portable read without changing its public result. */
export function draftReply<C extends object>(
  source: PortableRead<C, object>,
  { instructions, includeQuestion }: { instructions: string; includeQuestion?: boolean },
) {
  return new DraftRead(source, instructions, includeQuestion);
}

export type RequestTool<C extends object, R> = ServerTool<R> | PortableRead<C, Result<R>> | DraftRead<C>;
type Result<R> = R | Evidence<R> | string | null | undefined;

// Input types vary by key. The SDK validator owns the input/handler pairing.
/** An AI SDK tool registered server-side; executions return the app's reply type. */
export type ServerTool<R> = Tool &
  SdkOptions & {
    execute?: (...args: never[]) => Result<R> | PromiseLike<Result<R>> | AsyncIterable<Result<R>>;
  };
/** Extract the request's authorized context inside a tool's `execute`. */
export function toolContext<C extends object>({ experimental_context }: ToolExecutionOptions): C {
  if (!experimental_context || typeof experimental_context !== 'object') throw new TypeError('Missing request context');
  return experimental_context as C;
}

/**
 * Compile-time tool registration for a custom request: the tool map plus the
 * policies, guard and reply format shared across requests. Capture no user or
 * conversation state here — `prepare` supplies that per request.
 */
export type ReadRegistry<
  C extends object,
  R extends object,
  T extends Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape,
> = {
  /** Portable reads or SDK tools; executions receive the request's authorized `context`. */
  tools: T & Record<string, RequestTool<C, R>>;
  /** Per-tool authorization and lookup configuration. */
  policies?: ToolPolicies<NoInfer<T>, C, R>;
  /** Check shared input fields against the authorized context before executing a scoped tool. */
  guard?: {
    fields: Fields;
    check(fields: z.output<z.ZodObject<Fields>>, context: C): R | string | undefined | Promise<R | string | undefined>;
  };
  /** Wrap a plain reply message into the app's reply type. */
  reply(message: string, details?: Omit<import('./controls.js').Step, 'message'>): R;
  /** Map a tool failure to the reply shown to the user. */
  onToolError?(error: unknown, name: string, context: C): R | Promise<R>;
};

// Compile registration once. Capture neither a user nor a conversation here.
export function prepareReads<
  C extends object,
  R extends object,
  T extends Record<string, RequestTool<C, R>>,
  Fields extends z.ZodRawShape,
>({ tools, policies, guard, reply, onToolError }: ReadRegistry<C, R, T, Fields>) {
  for (const name of Object.keys(policies ?? {})) {
    if (!Object.hasOwn(tools, name)) throw new TypeError('Unknown tool policy: ' + name);
  }
  const definitions = Object.entries(tools).map(([name, entry]) => {
    checkNoPermissions(entry);
    const draft = entry instanceof DraftRead ? entry : undefined;
    const readTool = portableRead<C, Result<R>>(name, draft ? draft.source : entry);
    if (draft && !readTool) throw new TypeError('Expected a portable read for ' + name);
    const policy = policies && Object.hasOwn(policies, name) ? policies[name] : undefined;
    const { enabled, instructions, topic, lookup, presentation, read, progress, scoped } = policy ?? {};
    if (presentation && read) throw new TypeError('Presentation tools cannot be direct reads');
    const scope = scoped === false ? undefined : guard;
    const keys = scope ? Object.keys(scope.fields) : [];
    const tool = readTool ?? (entry as ServerTool<R>);
    const { inputSchema } = tool;
    if (keys.length && (!('safeExtend' in inputSchema) || !('shape' in inputSchema)))
      throw new TypeError('Shared fields require a Zod object');
    const schema = inputSchema as z.ZodObject;
    if (keys.some((key) => Object.hasOwn(schema.shape, key))) throw new TypeError('Duplicate scoped input: ' + name);
    const guarded = scope && keys.length ? schema.safeExtend(scope.fields) : schema;

    async function prepare(args: Record<string, unknown>, request: ToolContext<C>) {
      const input = keys.length ? { ...args } : args;
      if (scope) {
        const shared = Object.fromEntries(keys.map((key) => [key, input[key]]));
        for (const key of keys) delete input[key];
        const blocked = await scope.check(shared as z.output<z.ZodObject<Fields>>, request.context);
        request.abortSignal?.throwIfAborted();
        if (blocked !== undefined) return { blocked };
      }
      if (progress) await request.progress?.(progress);
      request.abortSignal?.throwIfAborted();
      return { input };
    }

    const policyFields = { name, enabled, instructions, topic, lookup, presentation, read };
    if (readTool) {
      const run = async (args: Record<string, unknown>, request: ToolContext<C>) => {
        const checked = await prepare(args, request);
        if ('blocked' in checked) return checked.blocked;
        const value = await readTool.execute(checked.input, request);
        if (!draft || value == null) return value;
        if (typeof value !== 'object' || value instanceof Evidence)
          throw new TypeError('Expected public facts from ' + name);
        return fromEvidence(value, {
          instructions: draft.instructions,
          includeQuestion: draft.includeQuestion,
          format: reply,
        });
      };
      return {
        permits: readTool.permits,
        bind(_messages: ModelMessage[], calendar?: CalendarOptions): ScopedRead<C, R> {
          const operation = defineTerminalTool(name, readTool.description, bindSchema(guarded, calendar), run);
          return {
            ...operation,
            ...policyFields,
            async execute(call, ctx, step) {
              const result = await operation.execute(call, { context: ctx, ...step });
              return typeof result === 'string' ? reply(result) : result;
            },
          };
        },
      };
    }

    const sdkTool = entry as ServerTool<R>;
    if ('kind' in sdkTool || 'approve' in sdkTool || 'constraints' in sdkTool)
      throw new TypeError('Expected an SDK read tool without action or approval policies: ' + name);
    const { execute } = sdkTool;
    if (!execute || sdkTool.needsApproval || sdkTool.type === 'provider')
      throw new TypeError('Expected an executable server tool without an approval flow');
    const definition: ServerTool<R> =
      scope || progress
        ? {
            ...sdkTool,
            inputSchema: keys.length ? guarded : sdkTool.inputSchema,
            async execute(args: Record<string, unknown>, sdk: ToolExecutionOptions) {
              const checked = await prepare(args, {
                context: toolContext<C>(sdk),
                progress: toolProgress(sdk),
                abortSignal: sdk.abortSignal,
              });
              if ('blocked' in checked) return checked.blocked;
              return execute(checked.input, sdk);
            },
          }
        : sdkTool;
    return {
      permits: undefined,
      async bind(messages: ModelMessage[]): Promise<ScopedRead<C, R>> {
        const operation = await fromAiSdkTool<unknown, Result<R>>(name, definition);
        return {
          ...operation,
          ...policyFields,
          async execute(call, ctx, step) {
            const result = await operation.execute(call, { experimental_context: ctx, ...step, messages });
            return typeof result === 'string' ? reply(result) : result;
          },
        };
      },
    };
  });

  return async (
    context: C,
    messages: ModelMessage[] = [],
    permissions?: readonly string[],
    calendar?: CalendarOptions,
  ): Promise<BoundRead<R>[]> => {
    const reads = await Promise.all(
      definitions.filter((d) => !d.permits || d.permits(permissions)).map((d) => d.bind(messages, calendar)),
    );
    return bindReads(reads, { context, onError: onToolError && ((error, name) => onToolError(error, name, context)) });
  };
}
