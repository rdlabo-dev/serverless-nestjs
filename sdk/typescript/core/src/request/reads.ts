import { bindGuard, type GuardFields, type ReadGuard } from '../tools/guard.js';
import { portableRead } from '../tools/registry.js';
import { checkNoPermissions } from '../tools/contract.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { ToolCall, ToolContext } from '../types/tool.js';
import { bindInput } from '../tools/input.js';
import type { CalendarOptions } from '../tools/calendar.js';
import { fromEvidence, Evidence } from '../tools/evidence.js';
import { DraftRead, FormattedRead, type ChatRead, type ReadResult as Result } from '../tools/rendering.js';

export interface BoundRead<Reply extends object> {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
  presentation?: boolean;
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute(
    call: ToolCall,
    context: Pick<ToolContext<object>, 'progress' | 'abortSignal'>,
  ): Promise<Reply | Evidence<Reply> | undefined>;
}

/**
 * Compile-time tool registration for a custom request: the tool map plus the
 * guard and reply format shared across requests. Capture no user or
 * conversation state here — `prepare` supplies that per request.
 */
export type ReadRegistry<C extends object, R extends object, Fields extends GuardFields> = {
  /** Portable reads; executions receive the request's authorized `context`. */
  tools: Record<string, ChatRead<C, R>>;
  /** Check shared input fields against the authorized context before executing a scoped tool. */
  guard?: ReadGuard<C, Fields, R | string>;
  /** Wrap a plain reply message into the app's reply type. */
  reply(message: string, details?: Omit<import('../tools/controls.js').Step, 'message'>): R;
  /** Map a tool failure to the reply shown to the user. */
  onToolError?(error: unknown, name: string, context: C): R | string | Promise<R | string>;
};

// Compile registration once. Capture neither a user nor a conversation here.
export function prepareReads<C extends object, R extends object, Fields extends GuardFields>({
  tools,
  guard,
  reply,
  onToolError,
}: ReadRegistry<C, R, Fields>) {
  const definitions = Object.entries(tools).map(([name, entry]) => {
    checkNoPermissions(entry);
    const draft = entry instanceof DraftRead ? entry : undefined;
    const formatted = entry instanceof FormattedRead ? entry : undefined;
    const readTool = portableRead<C, Result<R>>(name, draft?.source ?? formatted?.source ?? entry);
    if (!readTool) throw new TypeError('Expected a portable read for ' + name);
    const schema = readTool.inputSchema;
    const boundGuard = guard && bindGuard(name, schema, guard);
    const guarded = boundGuard?.schema ?? schema;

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
      name,
      enabled: readTool.enabled,
      bind(calendar?: CalendarOptions) {
        return defineTerminalTool(name, readTool.description, bindInput(guarded, calendar), run);
      },
    };
  });

  // Keep services in the closure and forward only the runtime callbacks.
  return (context: C, calendar?: CalendarOptions): BoundRead<R>[] =>
    definitions
      .filter(definition => definition.enabled(context))
      .map(({ name, bind }) => {
        const operation = bind(calendar);
        return {
          ...operation,
          async execute(call, { progress, abortSignal }) {
            abortSignal?.throwIfAborted();
            try {
              const result = await operation.execute(call, {
                context,
                toolCallId: call.id || crypto.randomUUID(),
                progress,
                abortSignal,
              });
              return typeof result === 'string' ? reply(result) : (result ?? undefined);
            } catch (error) {
              abortSignal?.throwIfAborted();
              if (!onToolError) throw error;
              const result = await onToolError(error, name, context);
              return typeof result === 'string' ? reply(result) : result;
            }
          },
        };
      });
}
