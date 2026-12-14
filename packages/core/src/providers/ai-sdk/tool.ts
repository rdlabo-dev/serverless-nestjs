import { modelSchema } from '../../tools/schema.js';
import { checkSdkOptions, type SdkOptions } from '../../tools/contract.js';
import { acceptArguments, parsedArguments } from '../../tools/arguments.js';
import { asSchema } from 'ai';
import type { Tool, ModelMessage, ToolExecutionOptions } from 'ai';
import type { ToolDefinition } from '../../tools/terminal.js';
import type { ToolCall } from '../../loop/turn.js';

type Progress = (stage: string, detail?: string) => Promise<void>;
type RuntimeOptions = ToolExecutionOptions & { progress?: Progress };
/** Extract the optional runtime progress callback from SDK tool options. */
export const toolProgress = (options: ToolExecutionOptions): Progress | undefined =>
  (options as RuntimeOptions).progress;

type SdkContext = {
  progress?: Progress;
  messages: ModelMessage[];
  abortSignal?: AbortSignal;
  experimental_context?: unknown;
};

// This boundary executes server tools with validated input and one final result.
// The caller supplies the exact non-system messages sent for this inference.
/** Convert an executable AI SDK server tool into a validated `ToolDefinition`. */
export async function fromAiSdkTool<Input, Reply = never>(
  name: string,
  definition: Tool<Input, Reply> & SdkOptions,
): Promise<ToolDefinition<SdkContext, Reply>> {
  checkSdkOptions(definition);
  const schema = asSchema(definition.inputSchema);
  const { execute, needsApproval } = definition;
  const validate = schema.validate;
  if (definition.type === 'provider' || !execute || !validate || needsApproval) {
    throw new Error('Expected an executable, validated server tool without an approval flow');
  }
  const parameters = await schema.jsonSchema;
  const wire = definition.strict === false ? { parameters, strict: false } : modelSchema(parameters, definition.strict);
  return {
    name,
    description: definition.description ?? name,
    ...wire,
    async validate(call: ToolCall) {
      const result = await validate(call.args);
      return result.success && acceptArguments(call, schema, result.value);
    },
    async execute(call: ToolCall, context: SdkContext) {
      context.abortSignal?.throwIfAborted();
      const parsed = parsedArguments<Input>(call, schema) ?? (await validate(call.args));
      context.abortSignal?.throwIfAborted();
      if (!parsed.success) {
        return undefined;
      }
      const options: RuntimeOptions = {
        ...(context.progress && { progress: context.progress }),
        toolCallId: call.id ?? crypto.randomUUID(),
        messages: context.messages,
        abortSignal: context.abortSignal,
        experimental_context: context.experimental_context ?? context,
      };
      const result = await execute('data' in parsed ? parsed.data : parsed.value, options);
      if (isAsyncIterable(result)) {
        let final: Reply | undefined;
        for await (const value of result) {
          final = value;
        }
        return final;
      }
      return result;
    },
  };
}
function isAsyncIterable<T>(value: T | AsyncIterable<T>): value is AsyncIterable<T> {
  return value != null && typeof value === 'object' && Symbol.asyncIterator in value;
}
