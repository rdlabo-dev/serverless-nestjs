import { portableRead, type PortableRead } from '../tools/registry.js';
import { checkNoPermissions } from '../tools/contract.js';
import { defineTerminalTool } from '../tools/terminal.js';
import type { ToolCall, ToolContext } from '../types/tool.js';
import { bindInput } from '../tools/input.js';
import type { CalendarOptions } from '../tools/calendar.js';
import { fromEvidence, Evidence } from '../tools/evidence.js';
import { wireValue } from '../context/outputs.js';

type ChatRead<C extends object, R> =
  | PortableRead<C, R | Evidence<R> | string | null | undefined>
  | PortableRead<C, unknown, import('../tools/input.js').ToolInput, true>;

export interface BoundRead<Reply extends object> {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute(
    call: ToolCall,
    context: Pick<ToolContext<object>, 'progress' | 'abortSignal'>,
  ): Promise<Reply | Evidence<Reply> | undefined>;
}

/**
 * Compile-time tool registration for a custom request: the tool map plus the
 * reply format shared across requests. Capture no user or conversation state here — `prepare` supplies that per request.
 */
export type ReadRegistry<C extends object, R extends object> = {
  /** Portable reads; executions receive the request's authorized `context`. */
  tools: Record<string, ChatRead<C, NoInfer<R>>>;
  /** Wrap a plain reply message into the app's reply type. */
  reply(message: string, details?: Omit<import('../tools/controls.js').Step, 'message'>): R;
};

// Compile registration once. Capture neither a user nor a conversation here.
export function prepareReads<C extends object, R extends object>({ tools, reply }: ReadRegistry<C, R>) {
  const definitions = Object.entries(tools).map(([name, entry]) => {
    checkNoPermissions(entry);
    const readTool = portableRead<C, R | Evidence<R> | string | null | undefined>(name, entry);
    if (!readTool) throw new TypeError('Expected a portable read for ' + name);
    return {
      enabled: readTool.enabled,
      validated: readTool.validated,
      bind(calendar?: CalendarOptions) {
        return defineTerminalTool(
          name,
          readTool.description,
          bindInput(readTool.inputSchema, calendar),
          (args, request: ToolContext<C>) => {
            request.abortSignal?.throwIfAborted();
            return readTool.execute(args, request);
          },
        );
      },
    };
  });

  // Keep services in the closure and forward only the runtime callbacks.
  return (context: C, calendar?: CalendarOptions, screen?: { instructions?: string; data?: object }): BoundRead<R>[] =>
    definitions
      .filter(definition => definition.enabled(context))
      .map(({ bind, validated }) => {
        const operation = bind(calendar);
        return {
          ...operation,
          async execute(call, { progress, abortSignal }) {
            abortSignal?.throwIfAborted();
            const result = await operation.execute(call, {
              context,
              toolCallId: call.id || crypto.randomUUID(),
              progress,
              abortSignal,
            });
            abortSignal?.throwIfAborted();
            if (validated && result !== undefined) {
              const value = wireValue(result);
              const facts = value !== null && typeof value === 'object' ? value : { result: value };
              return fromEvidence(screen?.data ? { data: screen.data, result: value } : facts, {
                instructions: [
                  screen?.instructions,
                  'Answer the question using only these facts. Preserve exact values and units.',
                ]
                  .filter(Boolean)
                  .join(' '),
                format: reply,
              });
            }
            return typeof result === 'string' ? reply(result) : (result ?? undefined);
          },
        };
      });
}
