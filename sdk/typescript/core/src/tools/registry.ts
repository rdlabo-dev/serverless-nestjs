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
import { reconcilers, resolveWrite } from './confirmation.js';
import { observe } from '../observe.js';
import { pageToolResult, pageCursor } from './result-page.js';
import { extendInput, bindGuard, type GuardFields, type ReadGuard } from './guard.js';
import { calendarAnchor, type CalendarOptions } from './calendar.js';
import type { SchemaView } from './schema.js';
import { dispatchCall, toolOutcomes } from './arguments.js';
import { actionStart, consumeApproval, modelOutput, readGrants, type ToolContext } from './terminal.js';
import {
  available,
  type Availability,
  descriptionOf,
  pairedDescription,
  checkBoundTool,
  checkNoPermissions,
  requiresOwner,
} from './contract.js';
import { bindOperation, previewRead, ToolKind, type Operation } from './define.js';

// Keep the executable operation private until its name is known. An SDK
// consumer must never see a raw action handler without its approval check.
export const definitions = new WeakMap<object, Explicit<ToolInput, unknown>>();

function definitionOf<T extends object>(value: T, definition: Explicit<ToolInput, unknown>): Readonly<T> {
  definitions.set(value, Object.freeze(definition));
  return Object.freeze(value);
}

export const previewPair = Symbol('catalog preview pair');
export type PreviewPair = { read: string; action: string; confirmation: boolean };

export const publicOutput = Symbol('public output schema');
export const bind = Symbol('bind operation');
export const actionDefinition = Symbol('portable action');
export type PortableAction<C extends object> = ToolOperation<C, false> & {
  readonly [actionDefinition]: true;
};
declare const readInput: unique symbol;
export const readDefinition = Symbol('portable read');
export interface PortableRead<
  C extends object,
  R,
  Protected extends boolean = boolean,
  S extends ToolInput = ToolInput,
  Value = R,
> extends ToolOperation<C, Protected> {
  readonly [readInput]?: { schema: S; value: Value };
  readonly [readDefinition]: {
    [previewRead]?: boolean;
    description: string;
    inputSchema: ToolInput;
    prepare?(
      args: Record<string, unknown>,
      context: C,
      signal?: AbortSignal,
    ): Promise<{ input: Record<string, unknown> } | { blocked: string }>;
    execute(input: unknown, options: ToolContext<C>): R | Promise<R>;
  };
}

export type GuardedReads<T, C extends object> = {
  [K in keyof T]: T[K] extends PortableRead<infer Services, infer Value, infer Protected>
    ? PortableRead<Services & C, Value | string, Protected>
    : never;
};

/** Apply a shared input check once, before registering reads with chat or MCP. */
export function guardReads<
  C extends object,
  Fields extends GuardFields,
  T extends Record<string, PortableRead<never, unknown>>,
>(guard: ReadGuard<C, Fields>, tools: T): GuardedReads<T, C>;
export function guardReads(
  guard: ReadGuard<object, GuardFields>,
  tools: Record<string, PortableRead<object, unknown>>,
) {
  if (requiresOwner in tools) throw new TypeError('Apply guards before binding a catalog owner');
  return Object.fromEntries(
    toolEntries(tools, 'input').map(({ name, entry, operation }) => {
      if (requiresOwner in entry) throw new TypeError('Apply guards before binding a catalog owner');
      const source = entry[readDefinition];
      if (!source || !operation || !('read' in operation)) throw new TypeError('Only reads can be guarded: ' + name);
      const bound = bindGuard(name, source.inputSchema, guard);
      const prepare = async (args: Record<string, unknown>, context: object, signal?: AbortSignal) => {
        const checked = await bound.prepare(args, context, signal);
        if ('blocked' in checked) return checked;
        return source.prepare ? source.prepare(checked.input, context, signal) : { input: checked.input };
      };
      // Chat runs prepare before reporting progress. Protocol callers use the same check inline.
      const wrapped = register(
        {
          kind: ToolKind.Read,
          title: entry.title,
          enabled: availabilityOf(entry),
          description: source.description,
          inputSchema: bound.schema,
          [previewRead]: source[previewRead],
          async execute(args: unknown, request: ToolContext<unknown>) {
            const checked = await prepare(
              args as Record<string, unknown>,
              request.context as object,
              request.abortSignal,
            );
            if ('blocked' in checked) return checked.blocked;
            const reauthorize = readGrants.get(request);
            if (reauthorize) await reauthorize();
            request.abortSignal?.throwIfAborted();
            return source.execute(checked.input, request as ToolContext<object>);
          },
        },
        entry[required],
      );
      return [
        name,
        definitionOf(
          {
            ...wrapped,
            [readDefinition]: Object.freeze({ ...source, inputSchema: bound.schema, prepare }),
          },
          definitions.get(wrapped)!,
        ),
      ];
    }),
  );
}

export function portableRead<C extends object, R>(name: string, entry: PortableRead<C, R> | object) {
  if (requiresOwner in entry) throw new TypeError('Screen reads cannot use owner-scoped catalog tools');
  if (!(bind in entry)) return;
  const operation = bindTool(name, entry, 'model');
  if (!operation || !('read' in operation) || !(readDefinition in entry))
    throw new TypeError('Screen tools must be reads');
  const read = entry as PortableRead<C, R>;
  return {
    ...read[readDefinition],
    enabled: (context: C) => available(availabilityOf(entry), context),
    permits: (permissions?: readonly string[]) => permits(read[required], permissions),
  };
}

const availability = Symbol('tool availability');
function availabilityOf(entry: object) {
  return (entry as { [availability]?: Availability })[availability];
}

export const required = Symbol('required permissions');

export function requirements(value: readonly string[]) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !Array.from(value).every(s => typeof s === 'string' && s.trim() === s && s.length)
  )
    throw new TypeError('Expected a nonempty list of permissions');
  return Object.freeze([...new Set<string>(value)]);
}

function permits(needed: readonly string[] | undefined, granted?: readonly string[]) {
  return needed === undefined
    ? granted === undefined
    : Array.isArray(granted) && needed.every(permission => granted.includes(permission));
}

// Capture definitions once, never a caller or the result of a predicate.
export function toolAvailability(tools: Record<string, object>) {
  const checks = new Map<string, Availability>();
  for (const [name, entry] of Object.entries(tools)) {
    const source =
      !('kind' in entry) && 'tool' in entry && entry.tool && typeof entry.tool === 'object' ? entry.tool : entry;
    const enabled = availabilityOf(source);
    if (enabled !== undefined) checks.set(name, enabled);
  }
  if (!checks.size) return;
  const names = Object.keys(tools);
  return (context?: unknown, allowed: readonly string[] = names) =>
    allowed.filter(name => available(checks.get(name), context));
}

type PermissionSource = { isPermission?(value: string): boolean };

function declaredPermissions(name: string, needed: readonly string[] | undefined, auth: PermissionSource) {
  if (!needed) throw new TypeError('Declare permissions on authenticated tool: ' + name);
  const known = auth.isPermission?.bind(auth);
  if (known && !needed.every(known)) throw new TypeError('Unknown permission on tool: ' + name);
  return needed;
}

// Both agent providers use this same catalog before offering tools to the model.
export function agentPermissions(tools: Record<string, object>, auth?: PermissionSource) {
  if (!auth) {
    if (Object.values(tools).some(entry => (entry as ToolOperation)?.[required] !== undefined))
      throw new TypeError('Tool permissions require auth');
    return () => [];
  }
  const entries = Object.entries(tools).map(([name, entry]) => {
    const needed = declaredPermissions(name, (entry as ToolOperation)[required], auth);
    return { name, needed, enabled: availabilityOf(entry) };
  });
  return (granted: readonly string[], context?: object) =>
    entries.filter(e => permits(e.needed, granted) && available(e.enabled, context)).map(e => e.name);
}
declare const requiresContext: unique symbol;
export const delegated = Symbol('agent delegation');
export interface AgentOperation<C extends object = object, Protected extends boolean = boolean> {
  readonly [delegated]?: true | { readonly action: string };
  readonly [required]: Protected extends true ? readonly string[] : undefined;
  readonly [requiresContext]?: (context: C) => void;
  [bind](name: string, io: SchemaView): ReturnType<typeof bindOperation>;
}

/** Standalone operations can run without a parent agent. */
export interface ToolOperation<C extends object = object, Protected extends boolean = boolean> extends AgentOperation<
  C,
  Protected
> {
  readonly [delegated]?: never;
  readonly title?: string;
  readonly [publicOutput]?: () => Record<string, unknown> | undefined;
}

// Handlers consume context contravariantly, so a catalog requires all
// services used by any of its entries, while preserving its exact keys.
export type AgentTools = Record<string, AgentOperation<never>>;
/** A shared map of chat and MCP tools consuming one application context. */
export type Tools<C extends object> = Record<string, ToolOperation<C>>;
export type PortableTools = Tools<never>;
export type ToolServices<T extends AgentTools> = T[keyof T & string] extends AgentOperation<infer C> ? C : never;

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
    readonly [bind]?: never;
    needsApproval?: never;
    constraints?: never;
  } & ({ inputSchema: S } | ([S] extends [undefined] ? { inputSchema?: never } : never));

/** Declare a portable read, proposal or confirmed action. The map key supplies its name. */
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Output = FinalOutput<Result>,
  Raw = unknown,
>(
  options: Explicit<S, Result, C, Output, Raw, ToolKind.Read> & { paginate?: false; permissions?: never },
): PortableRead<C extends object ? C : object, Output, false, InputOf<S>>;
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Output = FinalOutput<Result>,
  Raw = unknown,
>(
  options: Explicit<S, Result, C, Output, Raw, ToolKind.Read> & { paginate: boolean; permissions?: never },
): PortableRead<
  C extends object ? C : object,
  Awaited<ReturnType<typeof pageToolResult<Output>>>,
  false,
  InputOf<S>,
  Output
>;
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Raw = Fields,
>(
  options: Explicit<S, Result, C, unknown, Raw, ToolKind.Action> & { permissions?: never },
): PortableAction<C extends object ? C : object>;
export function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Raw = Fields,
>(
  options: Explicit<S, Result, C, unknown, Raw, ToolKind.Action | ToolKind.Proposal> & {
    permissions?: never;
  },
): ToolOperation<C extends object ? C : object, false>;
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
  if (definition.kind === ToolKind.Action) {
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
  return register(definition);
}

/** Register this read only where the preview display is safe to disclose. */
export function previewReadOf<C extends object>(
  action: PortableAction<C>,
): PortableRead<C, Omit<ToolPreview, 'revision'>, false> {
  const source = definitions.get(action);
  if (source?.kind !== ToolKind.Action || !source.preview || 'consume' in source)
    throw new TypeError('Expected an action with a preview before catalog registration');
  return register(
    {
      kind: ToolKind.Read,
      [previewRead]: true,
      enabled: source.enabled,
      description: 'Preview only, without applying changes. ' + source.description,
      inputSchema: source.inputSchema,
      async execute(input: ArgumentsOf<ToolInput>, request: ToolContext<unknown>) {
        const { preview } = await inspectAction(source, input, request);
        const { revision: _, ...display } = preview!;
        return display;
      },
    },
    undefined,
    displaySchema,
  ) as PortableRead<C, Omit<ToolPreview, 'revision'>, false>;
}

function register(
  options: Explicit<ToolInput, unknown>,
  needed?: readonly string[],
  output?: ToolOperation[typeof publicOutput],
): ToolOperation {
  if (bind in options) throw new TypeError('Cannot redefine a registered operation');
  if ('name' in options) throw new TypeError('The map key supplies the tool name');
  if ('paginate' in options && (options.kind !== ToolKind.Read || typeof options.paginate !== 'boolean'))
    throw new TypeError('Only reads can paginate');
  // Validate the public result once, before pagination. Catalog reads keep this
  // handler without exposing the model's cursor to the application.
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
    definition.inputSchema = extendInput(inputSchema, { cursor: pageCursor }, 'explicit paging');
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
      ...(definition.kind === ToolKind.Read && { [readDefinition]: Object.freeze(definition) }),
      [availability]: definition.enabled,
      [required]: needed,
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

export interface PermissionCatalog<P extends string> {
  isPermission(value: string): value is P;
}

/** Validate permission names independently of tool registration. */
export function definePermissions<const P extends Record<string, string>>(
  permissions: P,
): PermissionCatalog<P[keyof P]> {
  const known = new Set(requirements(Object.values(permissions)));
  return Object.freeze({ isPermission: (value: string): value is P[keyof P] => known.has(value) });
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
function linkDescriptions(
  tools: Record<string, object>,
  operation: { name: string; description: string },
  pair: PreviewPair,
) {
  const { read, action, confirmation } = pair;
  const { name, description } = operation;
  const forecast = tools[read];
  const change = tools[action];
  if (name !== read && name !== action) return;
  if (
    !forecast ||
    !(readDefinition in forecast) ||
    !(previewPair in forecast) ||
    forecast[previewPair] !== pair ||
    !change ||
    !(actionDefinition in change) ||
    !(previewPair in change) ||
    change[previewPair] !== pair
  )
    return;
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
  return Object.entries(tools).map(([name, entry]) => {
    if (!name.trim() || name === '__proto__' || !entry || typeof entry !== 'object')
      throw new TypeError('Invalid tool name or definition: ' + name);
    const operation = bindTool(name, entry, io);
    if (operation && previewPair in entry) linkDescriptions(tools, operation, entry[previewPair] as PreviewPair);
    if (!operation && 'parameters' in entry && !('inputSchema' in entry)) {
      checkBoundTool(entry);
      if (!('name' in entry) || entry.name !== name || !('validate' in entry) || typeof entry.validate !== 'function')
        throw new TypeError('Expected a validated tool with a matching name: ' + name);
    }
    return { name, entry, operation };
  });
}

// A protocol adapter can expose the same definitions without loading the agent.
// Every invocation parses arguments and uses the same action disclosure policy.
type BindingOptions = { auth?: PermissionSource | undefined };

export function bindTools<T extends PortableTools>(
  tools: T,
  options?: BindingOptions,
): ReturnType<typeof bindCatalog<ToolServices<T>>>;
export function bindTools<C extends object>(
  tools: Record<string, ToolOperation<C>>,
  options?: BindingOptions,
): ReturnType<typeof bindCatalog<C>>;
export function bindTools(tools: PortableTools, options?: BindingOptions) {
  return bindCatalog(tools, options?.auth);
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

function bindCatalog<C extends object>(tools: Record<string, ToolOperation<C>>, auth?: PermissionSource) {
  // Protocol clients supply input before defaults and transforms. Model catalogs also enforce provider constraints.
  return toolEntries(tools, 'input').map(({ operation, entry }) => {
    if (!operation) throw new TypeError('Use a portable tool with an explicit ToolKind');
    const { name, description, parameters } = operation;
    const needed = entry[required];
    const enabled = (context: C) => available(availabilityOf(entry), context);
    if (auth) declaredPermissions(name, needed, auth);
    const kind =
      'read' in operation ? ToolKind.Read : 'confirmation' in operation ? ToolKind.Action : ToolKind.Proposal;
    return {
      name,
      kind,
      title: entry.title,
      description,
      parameters,
      describe: descriptionOf(operation),
      permissions: needed,
      enabled,
      outputSchema: entry[publicOutput]?.(),
      permits: (granted?: readonly string[]) => permits(needed, granted),
      async execute(
        args: unknown,
        options: Omit<ToolContext<C>, 'toolCallId'> & {
          calendar?: CalendarOptions;
          permissions?: readonly string[];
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
        if (!permits(needed, options.permissions)) throw new TypeError('Missing tool permission');
        if (!enabled(options.context)) throw new Error('Tool disabled');
        const call = dispatchCall({ name, args }, 'standalone', calendarAnchor(options.calendar));
        let dispatchedKey: string | undefined;
        const context = {
          context: options.context,
          [consumeApproval]: options.consumeApproval,
          [actionStart]: (key?: string) => {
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
