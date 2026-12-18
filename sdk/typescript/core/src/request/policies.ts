import { bindGuard, type GuardFields, type ReadGuard } from '../tools/guard.js';
import type { ToolPolicies } from '../types/request.js';
import { portableRead } from '../tools/registry.js';
import { checkNoPermissions } from '../tools/contract.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { ToolContext } from '../types/tool.js';
import { bindInput } from '../tools/input.js';
import type { CalendarOptions } from '../tools/calendar.js';
import { bindReads, type ScopedRead, type BoundRead } from '../tools/scoped-reads.js';
import { fromEvidence, Evidence } from '../tools/evidence.js';
import { DraftRead, FormattedRead, type ChatRead, type ReadResult as Result } from '../tools/rendering.js';

/**
 * Compile-time tool registration for a custom request: the tool map plus the
 * policies, guard and reply format shared across requests. Capture no user or
 * conversation state here — `prepare` supplies that per request.
 */
export type ReadRegistry<
  C extends object,
  R extends object,
  T extends Record<string, ChatRead<C, R>>,
  Fields extends GuardFields,
> = {
  /** Portable reads; executions receive the request's authorized `context`. */
  tools: T & Record<string, ChatRead<C, R>>;
  /** Per-tool authorization and lookup configuration. */
  policies?: ToolPolicies<NoInfer<T>, C, R>;
  /** Check shared input fields against the authorized context before executing a scoped tool. */
  guard?: ReadGuard<C, Fields, R | string>;
  /** Wrap a plain reply message into the app's reply type. */
  reply(message: string, details?: Omit<import('../tools/controls.js').Step, 'message'>): R;
  /** Map a tool failure to the reply shown to the user. */
  onToolError?(error: unknown, name: string, context: C): R | string | Promise<R | string>;
};

// Compile registration once. Capture neither a user nor a conversation here.
export function prepareReads<
  C extends object,
  R extends object,
  T extends Record<string, ChatRead<C, R>>,
  Fields extends GuardFields,
>({ tools, policies, guard, reply, onToolError }: ReadRegistry<C, R, T, Fields>) {
  for (const name of Object.keys(policies ?? {})) {
    if (!Object.hasOwn(tools, name)) throw new TypeError('Unknown tool policy: ' + name);
  }
  const definitions = Object.entries(tools).map(([name, entry]) => {
    checkNoPermissions(entry);
    const draft = entry instanceof DraftRead ? entry : undefined;
    const formatted = entry instanceof FormattedRead ? entry : undefined;
    const readTool = portableRead<C, Result<R>>(name, draft?.source ?? formatted?.source ?? entry);
    if (!readTool) throw new TypeError('Expected a portable read for ' + name);
    const policy = policies && Object.hasOwn(policies, name) ? policies[name] : undefined;
    const { enabled, instructions, topic, lookup, presentation, routing, progress, scoped } = policy ?? {};
    if (policy && 'read' in policy) throw new TypeError('Use routing to select a read strategy');
    if (routing !== undefined && routing !== 'model' && routing !== 'reference')
      throw new TypeError('Unknown routing: ' + name);
    const read = routing === 'model' ? false : routing;
    if (presentation && read) throw new TypeError('Presentation tools cannot be direct reads');
    const scope = scoped === false ? undefined : guard;
    const schema = readTool.inputSchema;
    const boundGuard = scope && bindGuard(name, schema, scope);
    const guarded = boundGuard?.schema ?? schema;

    const policyFields = {
      name,
      instructions,
      topic,
      lookup,
      presentation,
      read,
      enabled: (context: C) => readTool.enabled(context) && (enabled === undefined || enabled(context)),
    };
    const run = async (input: object, request: ToolContext<C>) => {
      const args = input as Record<string, unknown>;
      const checked = boundGuard
        ? await boundGuard.prepare(args, request.context, request.abortSignal)
        : { input: args };
      if ('blocked' in checked) return checked.blocked;
      const validated = readTool.prepare
        ? await readTool.prepare(checked.input, request.context, request.abortSignal)
        : checked;
      if ('blocked' in validated) return validated.blocked;
      if (progress) await request.progress?.(progress);
      request.abortSignal?.throwIfAborted();
      const value = await readTool.execute(validated.input, request);
      if (formatted) return formatted.format(value, request.context);
      if (!draft || value == null || typeof value === 'string') return value;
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
      bind(calendar?: CalendarOptions): ScopedRead<C, R> {
        const operation = defineTerminalTool(name, readTool.description, bindInput(guarded, calendar), run);
        return {
          ...operation,
          ...policyFields,
          async execute(call, ctx, step) {
            const result = await operation.execute(call, {
              context: ctx,
              toolCallId: call.id || crypto.randomUUID(),
              ...step,
            });
            return typeof result === 'string' ? reply(result) : result;
          },
        };
      },
    };
  });

  return async (context: C, permissions?: readonly string[], calendar?: CalendarOptions): Promise<BoundRead<R>[]> => {
    const reads = definitions.filter(d => d.permits(permissions)).map(d => d.bind(calendar));
    return bindReads(reads, {
      context,
      onError:
        onToolError &&
        (async (error, name) => {
          const result = await onToolError(error, name, context);
          return typeof result === 'string' ? reply(result) : result;
        }),
    });
  };
}
