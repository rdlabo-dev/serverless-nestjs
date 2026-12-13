import type { ToolCall } from '../loop/turn.js';
import type { Evidence } from './evidence.js';

type StepContext = {
  progress?: (stage: string, detail?: string) => Promise<void>;
  abortSignal?: AbortSignal;
};

export interface ScreenLookup {
  key: string;
  instructions?: string;
  data?: object;
}

export interface ScreenOperation<Reply extends object> {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
  presentation?: boolean;
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute(call: ToolCall, context: StepContext): Promise<Reply | Evidence<Reply> | undefined>;
  // Only explicitly marked reads may be selected directly. Reference material
  // is never a substitute for a record when the classifier cannot decide.
  read?: boolean | 'reference';
  topic?: string;
  lookup?: ScreenLookup;
  instructions?: string;
}

export interface ScopedRead<Context extends object, Reply extends object> extends Omit<
  ScreenOperation<Reply>,
  'execute' | 'instructions' | 'lookup'
> {
  enabled?(context: Context): boolean;
  lookup?: ScreenLookup | ((context: Context) => ScreenLookup);
  instructions?: string | ((context: Context) => string);
  execute(call: ToolCall, context: Context, step: StepContext): Promise<Reply | Evidence<Reply> | null | undefined>;
}

// Keep application services in the closure. Pass runtime callbacks separately
// so getters, private fields and application property names remain intact.
export function bindReads<Context extends object, Reply extends object>(
  reads: readonly ScopedRead<Context, Reply>[],
  options: { context: Context; onError?(error: unknown, name: string): Reply | Promise<Reply> },
): ScreenOperation<Reply>[] {
  return reads
    .filter((tool) => {
      if (tool.enabled === undefined) return true;
      const enabled = tool.enabled(options.context);
      if (typeof enabled !== 'boolean') throw new TypeError('Expected a synchronous boolean for enabled: ' + tool.name);
      return enabled;
    })
    .map(({ enabled, instructions, lookup, ...tool }) => ({
      lookup: typeof lookup === 'function' ? lookup(options.context) : lookup,
      ...tool,
      instructions: typeof instructions === 'function' ? instructions(options.context) : instructions,
      read: tool.read ?? (!tool.presentation && !lookup),
      async execute(call, { progress, abortSignal }) {
        abortSignal?.throwIfAborted();
        try {
          return (await tool.execute(call, options.context, { progress, abortSignal })) ?? undefined;
        } catch (error) {
          abortSignal?.throwIfAborted();
          if (!options.onError) throw error;
          return options.onError(error, tool.name);
        }
      },
    }));
}
