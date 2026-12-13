import { screenRead, type PortableRead } from './registry.js';
import { checkNoPermissions, type SdkOptions } from './contract.js';
import type { ModelMessage, Tool, ToolExecutionOptions } from 'ai';
import type { z } from 'zod';
import { fromAiSdkTool, toolProgress } from '../providers/ai-sdk/tool.js';
import { bindReads, type ScopedRead, type ScreenOperation } from './scoped-reads.js';
import { fromEvidence, Evidence } from './evidence.js';

export class ScreenDraft<C extends object> {
  constructor(
    readonly source: PortableRead<C, object>,
    readonly instructions: string,
    readonly includeQuestion?: boolean,
  ) {}
}

/** Draft a screen reply from a portable read without changing its public result. */
export function forScreen<C extends object>(
  source: PortableRead<C, object>,
  { instructions, includeQuestion }: { instructions: string; includeQuestion?: boolean },
) {
  return new ScreenDraft(source, instructions, includeQuestion);
}

export type ScreenTool<C extends object, R> = ServerTool<R> | PortableRead<C, Result<R>> | ScreenDraft<C>;
type Result<R> = R | Evidence<R> | string | null | undefined;

export type ToolPolicy<C extends object, R extends object> = Pick<
  ScopedRead<C, R>,
  'enabled' | 'instructions' | 'read' | 'topic' | 'lookup' | 'presentation'
> & { progress?: string };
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

/** Per-tool authorization and routing hints keyed by tool name; unknown keys fail registration. */
export type ToolPolicies<T, C extends object, R extends object> = {
  [K in keyof T]?: ToolPolicy<C, R> & { scoped?: false };
};

/**
 * Compile-time tool registration for a screen assistant: the tool map plus the
 * policies, guard and reply format shared across requests. Capture no user or
 * conversation state here — `prepare` supplies that per request.
 */
export type ScreenRegistry<
  C extends object,
  R extends object,
  T extends Record<string, ScreenTool<C, R>>,
  Fields extends z.ZodRawShape,
> = {
  /** Portable reads or SDK tools; executions receive the request's authorized `context`. */
  tools: T & Record<string, ScreenTool<C, R>>;
  /** Per-tool authorization and lookup configuration. */
  policies?: ToolPolicies<NoInfer<T>, C, R>;
  /** Check shared input fields against the authorized context before executing a scoped tool. */
  guard?: {
    fields: Fields;
    check(fields: z.output<z.ZodObject<Fields>>, context: C): R | string | undefined | Promise<R | string | undefined>;
  };
  /** Wrap a plain reply message into the app's reply type. */
  reply(message: string): R;
  /** Map a tool failure to the reply shown to the user. */
  onToolError?(error: unknown, name: string, context: C): R | Promise<R>;
};

// Compile registration once. Capture neither a user nor a conversation here.
export function prepareScreenTools<
  C extends object,
  R extends object,
  T extends Record<string, ScreenTool<C, R>>,
  Fields extends z.ZodRawShape,
>({ tools, policies, guard, reply, onToolError }: ScreenRegistry<C, R, T, Fields>) {
  for (const name of Object.keys(policies ?? {})) {
    if (!Object.hasOwn(tools, name)) throw new TypeError('Unknown tool policy: ' + name);
  }
  const definitions = Object.entries(tools).map(([name, entry]) => {
    checkNoPermissions(entry);
    const draft = entry instanceof ScreenDraft ? entry : undefined;
    const readTool = screenRead<C, Result<R>>(name, draft ? draft.source : entry);
    if (draft && !readTool) throw new TypeError('Expected a portable read for ' + name);
    const tool: ServerTool<R> = readTool
      ? {
          inputSchema: readTool.inputSchema,
          description: readTool.description,
          execute: async (input: unknown, sdk: ToolExecutionOptions) => {
            const value = await readTool.execute(input, {
              context: toolContext<C>(sdk),
              abortSignal: sdk.abortSignal,
            });
            if (!draft || value == null) return value;
            if (typeof value !== 'object' || value instanceof Evidence)
              throw new TypeError('Expected public facts from ' + name);
            return fromEvidence(value, {
              instructions: draft.instructions,
              includeQuestion: draft.includeQuestion,
              format: reply,
            });
          },
        }
      : (entry as ServerTool<R>);
    const policy = policies && Object.hasOwn(policies, name) ? policies[name] : undefined;
    const { enabled, instructions, topic, lookup, presentation, read, progress, scoped } = policy ?? {};
    if (presentation && read) throw new TypeError('Presentation tools cannot be direct reads');
    if ('kind' in tool || 'approve' in tool || 'constraints' in tool)
      throw new TypeError('Expected an SDK read tool without action or approval policies: ' + name);
    const { execute, inputSchema } = tool;
    if (!execute || tool.needsApproval || tool.type === 'provider')
      throw new TypeError('Expected an executable server tool without an approval flow');
    const scope = scoped === false ? undefined : guard;
    const keys = scope ? Object.keys(scope.fields) : [];
    let definition = tool;
    if (scope || progress) {
      if (keys.length && (!('safeExtend' in inputSchema) || !('shape' in inputSchema)))
        throw new TypeError('Shared fields require a Zod object');
      const schema = inputSchema as z.ZodObject;
      if (keys.some((key) => Object.hasOwn(schema.shape, key))) throw new TypeError('Duplicate scoped input: ' + name);
      definition = {
        ...tool,
        inputSchema: scope && keys.length ? schema.safeExtend(scope.fields) : inputSchema,
        async execute(args: Record<string, unknown>, sdk: ToolExecutionOptions) {
          const ctx = toolContext<C>(sdk);
          const input = keys.length ? { ...args } : args;
          if (scope) {
            const shared = Object.fromEntries(keys.map((key) => [key, input[key]]));
            for (const key of keys) delete input[key];
            const blocked = await scope.check(shared as z.output<z.ZodObject<Fields>>, ctx);
            sdk.abortSignal?.throwIfAborted();
            if (blocked !== undefined) return blocked;
          }
          if (progress) await toolProgress(sdk)?.(progress);
          sdk.abortSignal?.throwIfAborted();
          return execute(input, sdk);
        },
      };
    }
    return { name, definition, permits: readTool?.permits, enabled, instructions, topic, lookup, presentation, read };
  });

  return async (
    context: C,
    messages: ModelMessage[] = [],
    permissions?: readonly string[],
  ): Promise<ScreenOperation<R>[]> => {
    const reads = await Promise.all(
      definitions
        .filter((d) => !d.permits || d.permits(permissions))
        .map(async ({ name, definition, permits: _permits, ...policy }): Promise<ScopedRead<C, R>> => {
          const operation = await fromAiSdkTool<unknown, Result<R>>(name, definition);
          return {
            ...operation,
            ...policy,
            async execute(call, ctx, step) {
              const result = await operation.execute(call, {
                experimental_context: ctx,
                ...step,
                messages,
              });
              return typeof result === 'string' ? reply(result) : result;
            },
          };
        }),
    );
    return bindReads(reads, { context, onError: onToolError && ((error, name) => onToolError(error, name, context)) });
  };
}
