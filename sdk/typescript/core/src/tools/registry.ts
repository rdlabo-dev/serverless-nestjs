import type { StandardSchemaV1 } from '@standard-schema/spec';
import {
  finalOutput,
  checkedOutput,
  type FinalOutput,
  type OutputPolicy,
  type Projection,
  type Fields,
} from './output.js';
import { emptyInput, fieldNames, type ToolInput, type ArgumentsOf } from './input.js';
import { displaySchema, inspectAction, type ToolPreview } from './preview.js';
import { pageToolResult, pagedInput } from './result-page.js';
import type { SchemaView } from './schema.js';
import type { ToolContext } from '../types/tool.js';
import { availability } from './access.js';
import { available, type Availability, pairedDescription, checkBoundTool, checkNoPermissions } from './contract.js';
import { bindOperation, previewRead, ToolKind, type Operation } from './define.js';

// Keep the executable operation private until its name is known. An SDK
// consumer must never see a raw action handler without its approval check.
const definitions = new WeakMap<object, Explicit<ToolInput, unknown>>();

function definitionOf<T extends object>(value: T, definition: Explicit<ToolInput, unknown>): Readonly<T> {
  definitions.set(identity(value), Object.freeze(definition));
  return Object.freeze(value);
}

// A shallow copy of a registered tool retains its binding function and disclosure policy.
function identity(entry: object) {
  return (entry as ToolOperation)?.[bind] ?? entry;
}

const publicPreviews = new WeakSet<object>();
const previewSources = new WeakMap<object, object>();
type PreviewPair = { read: string; action: string; confirmation: boolean };

export const publicOutput = Symbol('public output schema');
export const bind = Symbol('bind operation');
export const actionDefinition = Symbol('portable action');
declare const actionInput: unique symbol;
/** An action registered with tool() that retains its input schema and required application context. */
export type PortableAction<C extends object, S extends ToolInput = ToolInput> = ToolOperation<C> & {
  readonly [actionInput]?: S;
  readonly [actionDefinition]: true;
};
declare const readInput: unique symbol;
export const readDefinition = Symbol('portable read');
/** A read registered with tool() that retains its input schema, result type and required context. */
export interface PortableRead<C extends object, Value, S extends ToolInput = ToolInput> extends ToolOperation<C> {
  readonly [readInput]?: { schema: S; value: Value };
  readonly [readDefinition]: true;
}

declare const requiresContext: unique symbol;
/** A reusable tool definition that receives its name from the key in the application's tool map. */
export interface ToolOperation<C extends object = object> {
  readonly [requiresContext]?: (context: C) => void;
  [bind](name: string, io: SchemaView): ReturnType<typeof bindOperation>;
  readonly title?: string;
  readonly [publicOutput]?: () => Record<string, unknown> | undefined;
}

// Handlers consume context contravariantly, so a catalog requires all
// services used by any of its entries, while preserving its exact keys.
/** A shared map of chat and MCP tools consuming one application context. */
export type Tools<C extends object> = Record<string, ToolOperation<C>>;
/** A map of reusable tool definitions whose handlers may require different application services. */
export type PortableTools = Tools<never>;
/** The combined application context required by every tool in a map. */
export type ToolServices<T extends PortableTools> = T[keyof T & string] extends ToolOperation<infer C> ? C : never;

// Narrow both halves before contextual typing so reads and actions infer distinct execution contexts.
type InputOf<S> = S extends ToolInput ? S : typeof emptyInput;
type Explicit<
  S extends ToolInput | undefined,
  Result,
  C = unknown,
  Output = FinalOutput<Result>,
  Raw = unknown,
  K extends ToolKind = ToolKind,
> = Extract<Operation<InputOf<S>, Result, C, FinalOutput<Result>>, { kind: K }> &
  Extract<
    | ({ kind: ToolKind.Read; paginate?: boolean } & OutputPolicy<
        Output,
        Raw,
        [ArgumentsOf<InputOf<S>>, ToolContext<C>]
      >)
    | ({ kind: ToolKind.Action; paginate?: never } & Projection<FinalOutput<Result>, Raw>)
    | { kind: ToolKind.Proposal; paginate?: never; outputSchema?: never },
    { kind: K }
  > & {
    [previewRead]?: boolean;
    /** A synchronous availability check on the current host context. */
    enabled?: Availability<C>;
    /** Human-readable label for app and MCP displays. */
    title?: string;
    description: string;
    name?: never;
    permissions?: never;
    scopes?: never;
    readonly [bind]?: never;
    needsApproval?: never;
    constraints?: never;
  } & ({ inputSchema: S } | ([S] extends [undefined] ? { inputSchema?: never } : never));

/**
 * Declare a portable read, proposal or confirmed action. The map key supplies its name.
 * @param options - Tool kind, input schema and handlers. Actions can also supply an approval policy and preview.
 * @since 0.1.0
 */
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Output = FinalOutput<Result>,
  Raw = unknown,
>(
  options: Explicit<S, Result, C, Output, Raw, ToolKind.Read> & {
    outputSchema: StandardSchemaV1<Raw, Output>;
  },
): PortableRead<C extends object ? C : object, Output, InputOf<S>>;
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Output = FinalOutput<Result>,
  Raw = unknown,
>(
  options: Explicit<S, Result, C, Output, Raw, ToolKind.Read>,
): PortableRead<C extends object ? C : object, NoInfer<Output>, InputOf<S>>;
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Raw = Fields,
>(
  options: Explicit<S, Result, C, unknown, Raw, ToolKind.Action>,
): PortableAction<C extends object ? C : object, InputOf<S>>;
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Raw = Fields,
>(
  options: Explicit<S, Result, C, unknown, Raw, ToolKind.Action | ToolKind.Proposal>,
): ToolOperation<C extends object ? C : object>;
export function tool(options: object): unknown {
  checkNoPermissions(options);
  if (!('kind' in options)) throw new TypeError('A tool requires an explicit kind');
  // Resolve getters once so the policy checked here is also the one dispatched.
  const definition = { ...options } as Explicit<ToolInput, unknown>;
  for (const key of [
    bind,
    'inputSchema',
    'enabled',
    'name',
    'paginate',
    'outputSchema',
    'approve',
    'approval',
    'preview',
    'consume',
    'needsApproval',
    'constraints',
    'reconcile',
  ]) {
    if (key in options && !Object.hasOwn(definition, key))
      throw new TypeError('Tool policies must be own enumerable properties');
  }
  if (definition.inputSchema === undefined) definition.inputSchema = emptyInput;
  if (definition.title !== undefined && (typeof definition.title !== 'string' || !definition.title.trim()))
    throw new TypeError('Expected a nonempty tool title');
  if ('approve' in options) throw new TypeError('Use approval and preview for actions');
  const consultable =
    definition.kind === ToolKind.Action && !('approval' in definition) && typeof definition.preview === 'function';
  if (definition.kind === ToolKind.Action) {
    if (consultable) definition.approval = 'required';
    const { approval, preview } = definition;
    if (approval !== 'required' && approval !== 'not_required' && typeof approval !== 'function')
      throw new TypeError('Actions require approval');
    if ((approval !== 'not_required' || 'preview' in definition) && typeof preview !== 'function')
      throw new TypeError('Actions requiring approval need a preview');
  } else if ('approval' in options || 'preview' in options || 'consume' in options) {
    throw new TypeError('Only actions accept approval and preview');
  }
  const { enabled } = definition;
  if (enabled !== undefined && typeof enabled !== 'boolean' && typeof enabled !== 'function')
    throw new TypeError('Expected a boolean or synchronous enabled predicate');
  const { execute, kind } = definition;
  if (typeof execute === 'function') {
    definition.execute = (input: object, request: ToolContext<unknown>) => {
      if (kind === ToolKind.Read && !available(enabled, request.context)) throw new Error('Tool disabled');
      return finalOutput(execute(input, request), request.abortSignal);
    };
  }
  const entry = register(definition);
  if (consultable) publicPreviews.add(identity(entry));
  return entry;
}

// Expand only the chat snapshot. An explicit read owns disclosure even when it is disabled.
export function chatTools(tools: Tools<object>): Tools<object> {
  if (!tools || typeof tools !== 'object' || Array.isArray(tools)) throw new TypeError('Expected a tools map');
  const entries = Object.entries(tools);
  const explicit = new Set(entries.map(([, entry]) => previewSources.get(identity(entry))));
  const result: Tools<object> = Object.create(null);
  for (const [name, entry] of entries) {
    if (publicPreviews.has(identity(entry)) && !explicit.has(identity(entry))) {
      // Keep generated function names within the 64-character provider limit.
      const read = ('preview_' + name).slice(0, 64);
      if (Object.hasOwn(tools, read) || Object.hasOwn(result, read))
        throw new TypeError('Duplicate tool: ' + read + '. Register a named previewOf instead.');
      result[read] = previewOf(entry as PortableAction<object>);
    }
    result[name] = entry;
  }
  return result;
}

/** Register this read only where the preview display is safe to disclose. */
export function previewOf<C extends object, S extends ToolInput>(
  action: PortableAction<C, S>,
  enabled?: Availability<C>,
): PortableRead<C, Omit<ToolPreview, 'revision'>, S> {
  const source = definitions.get(identity(action));
  if (source?.kind !== ToolKind.Action || !source.preview || 'consume' in source)
    throw new TypeError('Expected an action with a preview before binding');
  const policy = enabled === undefined ? source : { ...source, enabled: enabled as Availability };
  const read = register(
    {
      kind: ToolKind.Read,
      [previewRead]: true,
      enabled: policy.enabled,
      description: 'Preview only, without applying changes. ' + source.description,
      inputSchema: source.inputSchema,
      async execute(input: ArgumentsOf<ToolInput>, request: ToolContext<unknown>) {
        const { preview } = await inspectAction(policy, input, request);
        const { revision: _, ...display } = preview!;
        return display;
      },
    },
    displaySchema,
  ) as PortableRead<C, Omit<ToolPreview, 'revision'>, S>;
  previewSources.set(identity(read), identity(action));
  return read;
}

function register(options: Explicit<ToolInput, unknown>, output?: ToolOperation[typeof publicOutput]): ToolOperation {
  if (bind in options) throw new TypeError('Cannot redefine a registered operation');
  if ('name' in options) throw new TypeError('The map key supplies the tool name');
  if ('paginate' in options && (options.kind !== ToolKind.Read || typeof options.paginate !== 'boolean'))
    throw new TypeError('Only reads can paginate');
  // Validate the public result once, before pagination.
  if ('outputSchema' in options) {
    if (options.kind === ToolKind.Read && typeof options.execute === 'function' && options.outputSchema) {
      const { outputSchema, execute, ...rest } = options;
      options = { ...rest, execute: checkedOutput(outputSchema, execute) };
      output = () => outputShape(outputSchema);
    } else if (
      options.kind === ToolKind.Action &&
      typeof options.toModelOutput === 'function' &&
      options.outputSchema
    ) {
      const { outputSchema, toModelOutput, ...rest } = options;
      options = { ...rest, toModelOutput: checkedOutput(outputSchema, toModelOutput) };
      output = () => outputShape(outputSchema);
    } else throw new TypeError('Only reads and projected actions accept outputSchema');
  }
  const { paginate, outputSchema: _, ...definition } = options;
  if (paginate && definition.kind === ToolKind.Read) {
    const { inputSchema, execute } = definition;
    if (typeof execute !== 'function') throw new TypeError('A tool needs an execute handler');
    if (fieldNames(inputSchema).includes('cursor')) throw new TypeError('Use either paginate or a native cursor');
    definition.inputSchema = pagedInput(inputSchema);
    definition.execute = async (args: unknown, request: ToolContext<unknown>) => {
      const { cursor, ...input } = args as Record<string, unknown>;
      return pageToolResult(await execute(input, request), typeof cursor === 'string' ? cursor : null);
    };
    // A page can have a different shape from the validated full result.
    output = undefined;
  }
  if (!Object.values(ToolKind).includes(definition.kind)) throw new TypeError('Unknown tool kind');
  return definitionOf(
    {
      ...(definition.kind === ToolKind.Action && { [actionDefinition]: true }),
      ...(definition.kind === ToolKind.Read && { [readDefinition]: true }),
      [availability]: definition.enabled,

      [publicOutput]: output,
      ...(definition.title && { title: definition.title }),
      [bind](name: string, io: SchemaView) {
        const operation = bindOperation({ ...definition, name }, io);
        if (definition.title) Object.assign(operation, { title: definition.title });
        return operation;
      },
    } satisfies ToolOperation & { [availability]: Availability | undefined },
    options,
  );
}

// Transforms and validation-only schemas may have no JSON output representation.
function outputShape(schema: StandardSchemaV1) {
  try {
    const spec = schema['~standard'] as Partial<ToolInput['~standard']>;
    const shape = spec.jsonSchema?.output({ target: 'draft-2020-12' });
    if (shape && typeof shape === 'object' && !Array.isArray(shape)) return shape;
  } catch {
    return;
  }
}

function bindTool(name: string, entry: object, io: SchemaView) {
  if (!(bind in entry)) return undefined;
  checkBoundTool(entry);
  if ('execute' in entry || typeof entry[bind] !== 'function')
    throw new TypeError('Cannot override a registered operation');
  const operation = (entry as ToolOperation)[bind](name, io);
  const output = (entry as ToolOperation)[publicOutput];
  if (io === 'model' && output && readDefinition in entry) {
    const schema = output();
    if (schema) Object.assign(operation, { [publicOutput]: schema });
  }
  return operation;
}

// A host may combine catalogs or rename operations. A name alone never establishes a pair.
function linkDescriptions(operation: { name: string; description: string }, pair: PreviewPair) {
  const { read, action, confirmation } = pair;
  const { name, description } = operation;
  const prefix = description + (/[.!?。！？]$/.test(description) ? ' ' : '. ');
  Object.assign(operation, {
    [pairedDescription](visible: ReadonlySet<string>, requireApproval = false) {
      if (!visible.has(read) || !visible.has(action)) return description;
      if (name === read) return prefix + 'For explicit change requests, call ' + action + ' directly.';
      const included =
        confirmation || requireApproval ? 'Includes preview and required confirmation. ' : 'Includes preview. ';
      return prefix + included + 'No prior preview call is needed.';
    },
  });
}

// Preserve the map's order for declaration and classify names consistently across providers.
export function toolEntries<T extends object>(tools: Record<string, T>, io: SchemaView = 'model') {
  if (!tools || typeof tools !== 'object' || Array.isArray(tools))
    throw new TypeError('Use a tools map keyed by name with tool()');
  const entries = Object.entries(tools);
  const names = new Map<object, string | null>();
  for (const [name, entry] of entries) names.set(identity(entry), names.has(identity(entry)) ? null : name);
  const pairs = new Map<string, PreviewPair>();
  for (const [read, entry] of entries) {
    const source = previewSources.get(identity(entry));
    if (!source) continue;
    const action = names.get(source);
    if (!action) continue;
    const pair = { read, action, confirmation: definitions.get(source)?.approval === 'required' };
    pairs.set(read, pair);
    pairs.set(action, pair);
  }
  return entries.map(([name, entry]) => {
    if (!name.trim() || name === '__proto__' || !entry || typeof entry !== 'object')
      throw new TypeError('Invalid tool name or definition: ' + name);
    const operation = bindTool(name, entry, io);
    const pair = pairs.get(name);
    if (operation && pair) linkDescriptions(operation, pair);
    return { name, entry, operation };
  });
}
