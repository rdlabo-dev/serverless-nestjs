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
  const wire =
    definition.strict === false ? { parameters, strict: false } : serverSchema(parameters, definition.strict);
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

// The SDK describes inputs before defaults are applied. Strict function
// calls must supply those fields explicitly, including inside union branches.
// Keep actual optional inputs optional and validate them on the server.
function serverSchema(input: object, strict?: boolean) {
  const parameters = structuredClone(input);
  let closed = true;
  function visit(schema: unknown) {
    if (!schema || typeof schema !== 'object') return;
    const node = schema as Record<string, unknown>;
    if (node.type === 'object' || node.properties) {
      const properties = Object.entries(node.properties ?? {});
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      for (const [key, child] of properties) {
        if (child && typeof child === 'object' && Object.hasOwn(child, 'default')) required.add(key);
        if (!required.has(key)) closed = false;
        visit(child);
      }
      if (required.size) node.required = [...required];
      if (node.additionalProperties !== false) closed = false;
    }
    for (const key of ['items', 'additionalProperties', 'not']) visit(node[key]);
    for (const key of ['anyOf', 'oneOf', 'allOf', 'definitions', '$defs', 'prefixItems'])
      if (node[key] && typeof node[key] === 'object') Object.values(node[key]).forEach(visit);
  }
  visit(parameters);
  return { parameters, strict: strict ?? closed };
}
