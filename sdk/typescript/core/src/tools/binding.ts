import { reconcilers, resolveWrite } from './confirmation.js';
import { observe } from '../utils/observe.js';
import { calendarAnchor, type CalendarOptions } from './calendar.js';
import { dispatchCall } from './arguments.js';
import { toolOutcomes } from './outcomes.js';
import { actionStart, consumeApproval, modelOutput } from './terminal.js';
import type { ToolContext } from '../types/tool.js';
import { available, descriptionOf } from './contract.js';
import { ToolKind } from './define.js';
import { availabilityOf } from './access.js';
import { publicOutput, toolEntries, type PortableTools, type ToolOperation, type ToolServices } from './registry.js';

// A protocol adapter can expose the same definitions without loading the agent.
// Every invocation parses arguments and uses the same action disclosure policy.
type BindingOptions = { authenticated?: boolean };

/** Bind named tools for direct invocation with argument validation, access checks and approval handling. */
export function bindTools<T extends PortableTools>(
  tools: T,
  options?: BindingOptions,
): ReturnType<typeof bindCatalog<ToolServices<T>>>;
/** Bind tools that share a known application context for direct invocation. */
export function bindTools<C extends object>(
  tools: Record<string, ToolOperation<C>>,
  options?: BindingOptions,
): ReturnType<typeof bindCatalog<C>>;
export function bindTools(tools: PortableTools, options?: BindingOptions) {
  return bindCatalog(tools, options?.authenticated);
}

function bindCatalog<C extends object>(tools: Record<string, ToolOperation<C>>, authenticated?: boolean) {
  // Protocol clients supply input before defaults and transforms. Model catalogs also enforce provider constraints.
  return toolEntries(tools, 'input').map(({ operation, entry }) => {
    if (!operation) throw new TypeError('Use a portable tool with an explicit ToolKind');
    const { name, description, parameters } = operation;

    const enabled = (context: C) => available(availabilityOf(entry), context);
    if (authenticated && availabilityOf(entry) === undefined)
      throw new TypeError('Declare enabled on authenticated tool: ' + name);
    const kind =
      'read' in operation ? ToolKind.Read : 'confirmation' in operation ? ToolKind.Action : ToolKind.Proposal;
    return {
      name,
      kind,
      title: entry.title,
      description,
      parameters,
      describe: descriptionOf(operation),
      enabled,
      outputSchema: entry[publicOutput]?.(),

      async execute(
        args: unknown,
        options: Omit<ToolContext<C>, 'toolCallId'> & {
          calendar?: CalendarOptions;

          reauthorize?: () => Promise<void>;
          /** Trusted hosts atomically consume an exact approval and return its business key. */
          consumeApproval?: (
            name: string,
            input: unknown,
            preview: import('./preview.js').ToolPreview,
          ) => Promise<string | undefined>;
          onInvalidArguments?: (fields: string[]) => void;
          /** Best-effort dispatch notification. Use authorization for admission decisions. */
          onActionStart?: () => void;
        },
      ) {
        if ('permissions' in options) throw new TypeError('Use enabled on the tool');
        if (!enabled(options.context)) throw new Error('Tool disabled');
        const call = dispatchCall({ name, args }, 'standalone', calendarAnchor(options.calendar));
        let dispatchedKey: string | undefined;
        const context = {
          context: options.context,
          [consumeApproval]: options.consumeApproval,
          [actionStart](key?: string) {
            dispatchedKey = key;
            observe(() => options.onActionStart?.());
          },
          abortSignal: options.abortSignal,
          progress: options.progress,
        };
        options.abortSignal?.throwIfAborted();
        if (!(await operation.validate(call, options.onInvalidArguments))) return undefined;
        if (options.reauthorize) {
          await options.reauthorize();
          toolOutcomes.set(call, { end() {}, reauthorize: options.reauthorize });
        }
        options.abortSignal?.throwIfAborted();
        if ('read' in operation) return operation.read(call, context);
        try {
          return modelOutput(operation, await operation.execute(call, context));
        } catch (error) {
          // Standalone transports have no thread to resume. Query the exact
          // dispatched claim once. Never manufacture a key or replay a write.
          const reconcile = reconcilers.get(operation);
          if (!reconcile || !dispatchedKey) throw error;
          const { abortSignal } = options;
          abortSignal?.throwIfAborted();
          await options.reauthorize?.();
          abortSignal?.throwIfAborted();
          const status = await reconcile({
            idempotencyKey: dispatchedKey,
            context: options.context,
            abortSignal,
          });
          const resolution = resolveWrite(status);
          if (resolution === 'conflict') throw error;
          return resolution === 'completed' ? { status, outputOmitted: true } : { status };
        }
      },
    };
  });
}
