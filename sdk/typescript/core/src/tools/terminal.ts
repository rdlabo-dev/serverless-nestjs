import { actionInput, inspectAction, reviewDisplay, type ActionPolicy, type ToolPreview } from './preview.js';
import policy from './write-policy.js';
import { wireValue } from '../context/outputs.js';
import { record } from '../json.js';
import { fieldNames, parseArguments, type ToolInput, type ArgumentsOf } from './input.js';
import {
  completedAction,
  operationReceipt,
  unexecutedAction,
  unknownAction,
  renderReceipt,
  deferredStart,
  receiptApprovals,
  receiptKeys,
  receiptReviews,
} from './receipt.js';
import {
  delegatedProposals,
  approvalKey,
  reconcilers,
  writeBoundary,
  RenewApproval,
  encode,
  Pause,
  resumable,
} from './confirmation.js';
import { calendarFactory } from './calendar-schema.js';
import { checkReadOutput, toolOutcomes } from './outcomes.js';
import { snapshotArguments, agentInput, callCalendar } from './arguments.js';
import { hasUndeclaredFields, lostUnionFields, toolSchema, type SchemaView } from './schema.js';
import { available, type Availability, checkNoPermissions, type BoundOptions } from './contract.js';
import { acceptArguments, parsedArguments, lostTargets } from './arguments.js';
import type { ToolCall } from './call.js';

// A catalog tool defined from an object schema. The definition is provider-neutral:
// name, description, and parameters as JSON Schema; each protocol adapter
// serializes it onto its own wire shape. Structurally assignable to TurnTool.
export interface ToolDefinition<Context, Reply> extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict: boolean;
  // Schema check run when the step's verdicts are fixed — a failing call is
  // recorded 'invalid' before any sibling executes.
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  execute: (call: ToolCall, context: Context) => Promise<Reply | undefined>;
}

// A definition without a handler — declaration only, not executable.
export interface ToolDeclaration extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict: boolean;
  execute?: undefined;
}

// The optional handler receives validated input; an executable definition is a
// TurnTool with the same execute(call, context) contract as runTurn, where
// undefined rejects the call for a retry. Handlers may be sync or async.
interface GuardedTool<S extends ToolInput, Context, Reply, Name extends string> {
  name: Name;
  description: string;
  inputSchema: S;
  permissions?: never;
  outputSchema?: never;
  kind?: never;
  paginate?: never;
  approve?: never;
  needsApproval?: never;
  // Checked on validated arguments immediately before execution. A returned
  // explanation terminates the call without running the handler.
  constraints?: readonly ((args: ArgumentsOf<S>, context: Context) => Reply | undefined | Promise<Reply | undefined>)[];
  execute: (args: ArgumentsOf<S>, context: Context) => Reply | Promise<Reply>;
  strict?: boolean;
}
export function defineTerminalTool<S extends ToolInput, Context = unknown, Reply = never, Name extends string = string>(
  options: GuardedTool<S, Context, Reply, Name>,
): ToolDefinition<Context, Reply> & { name: Name };
export function defineTerminalTool<S extends ToolInput, Context = unknown, Reply = never, Name extends string = string>(
  name: Name,
  description: string,
  schema: S,
  execute: (args: ArgumentsOf<S>, context: Context) => Reply | Promise<Reply>,
  strict?: boolean,
  io?: SchemaView,
  snapshot?: (value: ArgumentsOf<S>) => ArgumentsOf<S>,
): ToolDefinition<Context, Reply> & { name: Name };
export function defineTerminalTool<S extends ToolInput, Name extends string = string>(
  name: Name,
  description: string,
  schema: S,
  execute?: undefined,
  strict?: boolean,
): ToolDeclaration & { name: Name };
export function defineTerminalTool<S extends ToolInput, Context = unknown, Reply = never>(
  input: string | GuardedTool<S, Context, Reply, string>,
  description?: string,
  schema?: S,
  execute?: (args: ArgumentsOf<S>, context: Context) => Reply | Promise<Reply>,
  strict?: boolean,
  io: SchemaView = 'model',
  snapshot?: (value: ArgumentsOf<S>) => ArgumentsOf<S>,
): ToolDefinition<Context, Reply> | ToolDeclaration {
  if (typeof input !== 'string') {
    checkNoPermissions(input);
    if ('outputSchema' in input) throw new TypeError('Use a portable tool for outputSchema');
    if ('paginate' in input) throw new TypeError('Use a portable read for pagination');
    if ('kind' in input || 'approve' in input || 'needsApproval' in input)
      throw new TypeError('Use tool() with kind "action" and approval for an operation requiring confirmation');
    if (typeof input.execute !== 'function') throw new TypeError('A terminal tool needs an execute handler');
    return defineTerminalTool(
      input.name,
      input.description,
      input.inputSchema,
      async (args, context: Context) => {
        const signal = (context as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
        signal?.throwIfAborted();
        for (const check of input.constraints ?? []) {
          const blocked = await check(args, context);
          signal?.throwIfAborted();
          if (blocked !== undefined) return blocked;
        }
        return input.execute(args, context);
      },
      input.strict,
    );
  }
  if (!schema || description === undefined) throw new TypeError('Missing tool definition');
  const name = input;
  const declaration = { name, description, ...toolSchema(schema, io, strict) };
  const parse = async (call: ToolCall) => {
    if (io !== 'model') return parseArguments(schema, call.args, callCalendar(call));
    const unions = new Set<object>();
    const invalid = { success: false as const, issues: [] };
    if (hasUndeclaredFields(declaration.parameters, call.args, unions)) return invalid;
    const parsed = await parseArguments(schema, call.args, callCalendar(call));
    if (parsed.success && lostUnionFields(unions, call.args, parsed.data)) {
      lostTargets.add(call);
      return invalid;
    }
    return parsed;
  };
  return execute
    ? {
        ...declaration,
        async validate(call: ToolCall, invalid?: (fields: string[]) => void) {
          const parsed = await parse(call);
          if (parsed.success) return acceptArguments(call, schema, snapshot ? snapshot(parsed.data) : parsed.data);
          // Never forward argument values, custom messages or client-supplied keys.
          if (invalid) {
            const fields = parsed.issues.map(({ path }) => {
              const key = path?.[0];
              return typeof key === 'object' ? key.key : key;
            });
            invalid(fieldNames(schema).filter(key => fields.includes(key)));
          }
          return false;
        },
        execute: async (call: ToolCall, context: Context) => {
          const parsed = parsedArguments<ArgumentsOf<S>>(call, schema) ?? (await parse(call));
          return parsed.success ? execute(parsed.data, context) : undefined;
        },
      }
    : declaration;
}

export interface ToolContext<C> {
  /** Private server services. Never included in a model prompt. */
  readonly context: C;
  /** Provider call ID, or a fresh ID for a local invocation. */
  readonly toolCallId: string;
  readonly abortSignal?: AbortSignal;
  /** Optional screen progress channel. Use only display-safe stage and detail values. */
  readonly progress?: (stage: string, detail?: string) => Promise<void>;
}

export interface ActionContext<C> extends ToolContext<C> {
  /** On confirmed writes, pass this key to the business API for idempotency. */
  readonly idempotencyKey?: string;
  readonly expectedVersion?: string;
}

function executionContext(ctx: unknown, id?: string): ToolContext<unknown> {
  const source = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    toolCallId: id || crypto.randomUUID(),
    context: 'context' in source ? source.context : undefined,
    ...('progress' in source &&
      typeof source.progress === 'function' && {
        progress: source.progress as ToolContext<unknown>['progress'],
      }),
    abortSignal: 'abortSignal' in source && source.abortSignal instanceof AbortSignal ? source.abortSignal : undefined,
  };
}

// Keep host authorization callbacks off the public invocation object.
export const readGrants = new WeakMap<ToolContext<unknown>, () => Promise<void>>();

// A read supplies model-visible evidence. It is never a terminal HTTP reply.
export interface ReadTool extends ToolDeclaration {
  validate: ToolDefinition<unknown, unknown>['validate'];
  read(call: ToolCall, context?: unknown): Promise<unknown>;
}

export function defineRead<S extends ToolInput, Name extends string, Facts>(
  name: Name,
  description: string,
  schema: S,
  lookup: (args: ArgumentsOf<S>, options: ToolContext<unknown>) => Facts | Promise<Facts>,
  io: SchemaView = 'model',
  snapshotInput?: (value: ArgumentsOf<S>) => ArgumentsOf<S>,
): ReadTool & { name: Name } {
  function read(args: ArgumentsOf<S>, { options, snapshot }: { options: ToolContext<unknown>; snapshot?: ToolCall }) {
    const value = lookup(args, options);
    if (!snapshot) return value;
    // Snapshot synchronous results before a sibling read can reuse the same object.
    const asynchronous = typeof (value as PromiseLike<unknown> | null)?.then === 'function';
    const capture = (result: unknown) => {
      checkReadOutput(snapshot, result, asynchronous);
      return wireValue(result);
    };
    return asynchronous ? Promise.resolve(value).then(capture) : capture(value);
  }
  const { execute, ...definition } = defineTerminalTool(name, description, schema, read, undefined, io, snapshotInput);
  return {
    ...definition,
    async validate(call, invalid) {
      if (!(await definition.validate(call, invalid))) return false;
      snapshotArguments(call);
      return true;
    },
    read(call, ctx) {
      const options = executionContext(ctx, call.id);
      const snapshot = io === 'model' && agentInput(call) !== undefined ? call : undefined;
      const reauthorize = toolOutcomes.get(call)?.reauthorize;
      if (!reauthorize) return execute(call, { options, snapshot });
      readGrants.set(options, reauthorize);
      return execute(call, { options, snapshot }).finally(() => readGrants.delete(options));
    },
  };
}

export type ActionProjection<T> = (result: T) => Record<string, unknown> | Promise<Record<string, unknown>>;
const project = Symbol('public action fields');

export function isOperation(tool: object) {
  return (
    ('confirmation' in tool && tool.confirmation === true) || ('presentation' in tool && tool.presentation === true)
  );
}

// Host-facing terminal replies can contain private results. Every model adapter must
// cross this boundary before preparing evidence or recording observations.
export async function modelOutput(tool: object, outcome: unknown): Promise<unknown> {
  if (!isOperation(tool)) return outcome;
  if (!outcome || typeof outcome !== 'object' || !('status' in outcome)) return undefined;
  const { status } = outcome;
  if (status === 'confirmation_required' || status === 'proposed') return { status };
  if (status !== 'completed') return undefined;
  if (project in outcome && typeof outcome[project] === 'function') {
    try {
      const projection = await outcome[project]();
      if (record(projection)) {
        const fields: Record<string, unknown> = JSON.parse(encode(projection, 'projection'));
        return { ...fields, status };
      }
    } catch {
      // The write already succeeded. Never retry it or expose a projection error.
    }
  }
  return { status };
}

// Protocol adapters can distinguish preflight errors from uncertain writes.
export const consumeApproval = Symbol('host approval');
type HostApproval = (name: string, input: unknown, preview: ToolPreview) => Promise<string | undefined>;
export const actionStart = Symbol('action start');
type DispatchObserver = { [actionStart]?: (key?: string) => void };
// The model may propose arguments. Only the host can approve a mutation.
// Authorization, confirmation receipts and idempotency keys belong to the host.
// Keep the operation outcome even if a later projection or draft fails.
function tracked<T extends { status: 'completed' | 'proposed' | 'confirmation_required' }>(
  execute: (call: ToolCall, ctx: unknown) => Promise<T | undefined>,
) {
  return async (call: ToolCall, ctx: unknown) => {
    const value = await execute(call, ctx);
    if (value) toolOutcomes.get(call)?.end(value.status, operationReceipt({ status: value.status }));
    return value;
  };
}
export function defineAction<S extends ToolInput, Name extends string, Result>(
  name: Name,
  description: string,
  schema: S,
  options: ActionPolicy<ArgumentsOf<S>, unknown> & {
    enabled?: Availability;
    permissions?: never;
    reconcile?: import('./confirmation.js').Reconcile<unknown>;
    reply?: (result: Result) => string;
    toModelOutput?: ActionProjection<Result>;
    consume?: (input: ArgumentsOf<S>, invocation: ToolContext<unknown>) => Promise<boolean>;
    execute(args: ArgumentsOf<S>, options: ActionContext<unknown>): Result | Promise<Result>;
  },
  io: SchemaView = 'model',
) {
  checkNoPermissions(options);
  function reply(result: Result) {
    try {
      const text: unknown = options.reply?.(result);
      if (text instanceof Promise) void text.catch(() => {});
      if (typeof text === 'string' && text.trim()) return text;
    } catch {
      // Formatting cannot undo the write.
    }
    return completedAction;
  }
  const boundary = Symbol();
  const review = Symbol();
  const forceApproval = Symbol();
  const proposalOnly = Symbol();
  const waiting = new WeakMap<object, ToolPreview>();
  function conflict(result: unknown) {
    return record(result) && Object.keys(result).length === 1 && result.status === 'version_conflict';
  }
  const tool = defineTerminalTool(
    name,
    description,
    schema,
    async (args, { ctx, id, reauthorize }: { ctx: unknown; id?: string; reauthorize?: () => Promise<void> }) => {
      const request = executionContext(ctx, id);
      const delegated = (ctx as { [proposalOnly]?: boolean })?.[proposalOnly];
      const receipt = options.consume;
      if (delegated && (!options.preview || receipt)) return;
      const { requirement, preview } = await inspectAction(options, args, request);
      const reviewPreview = (ctx as { [review]?: import('./confirmation.js').ExecutionConfig['reviewPreview'] })?.[
        review
      ];
      async function reviewTarget(target: ToolPreview) {
        if (!reviewPreview) return true;
        if (reauthorize) await reauthorize();
        request.abortSignal?.throwIfAborted();
        const proceed = await reviewDisplay(target, reviewPreview);
        request.abortSignal?.throwIfAborted();
        return proceed;
      }
      if (preview && reviewPreview) {
        const proceed = await reviewTarget(preview);
        request.abortSignal?.throwIfAborted();
        if (!proceed) return { status: 'confirmation_required' as const, proposal: { name, args } };
      }
      const required =
        delegated || (ctx as { [forceApproval]?: boolean })?.[forceApproval] || requirement === 'required';
      const consume = (ctx as { [consumeApproval]?: HostApproval })?.[consumeApproval];
      let hostKey: string | undefined;
      if (required && consume && preview && !receipt && !delegated) {
        if (reauthorize) await reauthorize();
        request.abortSignal?.throwIfAborted();
        hostKey = await consume(name, structuredClone(args), structuredClone(preview));
        request.abortSignal?.throwIfAborted();
        if (typeof hostKey !== 'string' || !hostKey.trim()) hostKey = undefined;
        if (hostKey) {
          if (reauthorize) await reauthorize();
          request.abortSignal?.throwIfAborted();
          const current = await inspectAction(options, args, request);
          if (!current.preview || approvalKey(preview) !== approvalKey(current.preview)) hostKey = undefined;
        }
      }
      if (receipt && reviewPreview) receiptReviews.set(request, reviewTarget);
      const approved = required
        ? !!hostKey
        : !receipt || (receiptApprovals.has(receipt) && (await receipt(args, request)));
      request.abortSignal?.throwIfAborted();
      const journal = (ctx as { [boundary]?: ReturnType<typeof writeBoundary.get> } | undefined)?.[boundary];
      const step = policy.approval[approved === true ? 'approved' : 'pending'][journal ? 'journaled' : 'direct'];
      if (step === 'confirm') {
        const outcome = { status: 'confirmation_required' as const, proposal: { name, args } };
        if (preview && !receipt) waiting.set(outcome, preview);
        return outcome;
      }
      const key = step === 'claim' ? await journal!.claim(receiptKeys.get(request)) : hostKey;
      // Approval and a durable claim can both outlive a grant.
      if (reauthorize) await reauthorize();
      if (journal && (request.abortSignal?.aborted || Date.now() >= journal.expiresAt)) {
        throw new Error('Cancelled or expired before dispatch');
      }
      request.abortSignal?.throwIfAborted();
      // Approval and dispatch share one private invocation, including checkpointed writes.
      const invocation = receipt ? request : { ...request };
      if (key) Object.assign(invocation, { idempotencyKey: key });
      if (preview) Object.assign(invocation, { expectedVersion: preview.revision });
      // The scoped executor consumes its receipt before reporting dispatch.
      const businessKey = key ?? receiptKeys.get(request);
      if (!available(options.enabled, request.context)) throw new Error('Tool disabled');
      const notify = () => (ctx as DispatchObserver | undefined)?.[actionStart]?.(businessKey);
      const deferred = deferredStart.get(request);
      if (deferred) deferred.notify = notify;
      else notify();
      request.abortSignal?.throwIfAborted();
      const result = await options.execute(preview ? structuredClone(args) : args, invocation);
      if ((preview || deferred) && conflict(result)) {
        await journal?.release();
        const outcome = { status: 'confirmation_required' as const, proposal: { name, args } };
        if (!receipt && !consume) {
          if (reauthorize) await reauthorize();
          request.abortSignal?.throwIfAborted();
          const updated = await inspectAction(options, args, request);
          if (updated.preview && (await reviewTarget(updated.preview))) {
            request.abortSignal?.throwIfAborted();
            waiting.set(outcome, updated.preview);
          }
        }
        return outcome;
      }
      const outcome = { status: 'completed' as const, result };
      if (options.reply) Object.defineProperty(outcome, renderReceipt, { value: () => reply(result) });
      const projectResult = options.toModelOutput;
      if (projectResult) Object.defineProperty(outcome, project, { value: () => projectResult(result) });
      return outcome;
    },
    undefined,
    io,
    // Detach a schema's reusable output before any asynchronous approval or grant check.
    value => (options.consume || options.preview ? actionInput(value) : structuredClone(value)),
  );
  const execute = tracked((call, ctx) =>
    tool.execute(call, { ctx, id: call.id, reauthorize: toolOutcomes.get(call)?.reauthorize }),
  );
  const action = {
    ...tool,
    confirmation: true as const,
    async execute(call: ToolCall, ctx: unknown) {
      const input = agentInput(call);
      const journal = writeBoundary.get(call);
      const observer = toolOutcomes.get(call);
      // A catalog can still refuse the operation after a durable claim.
      // Only the actual handler boundary makes the outcome uncertain.
      let started = false;
      const context = observer
        ? {
            ...(ctx as object),
            [actionStart]: (key?: string) => {
              started = true;
              (ctx as DispatchObserver | undefined)?.[actionStart]?.(key);
            },
            [proposalOnly]: delegatedProposals.has(call),
            [forceApproval]: observer.requireApproval,
            [review]: observer.reviewPreview,
            [boundary]: journal,
          }
        : ctx;
      const result = await execute(call, context).catch(async error => {
        observer?.end('failed', started ? unknownAction : unexecutedAction);
        if (!started) await journal?.release();
        throw error;
      });
      if (result?.status === 'completed') await journal?.complete();
      const confirmation = result && waiting.get(result);
      if ((observer?.interrupts || journal) && input !== undefined && confirmation) {
        const stored = calendarFactory(schema) ? { input, calendar: callCalendar(call) } : input;
        throw new Pause(name, encode(stored), encode(call.args), confirmation);
      }
      return result;
    },
  };
  if (options.reconcile) reconcilers.set(action, options.reconcile);
  resumable.set(action, async (command, request, claim, start, previewMatches) => {
    const saved = JSON.parse(command.input);
    if (calendarFactory(schema) && !saved?.calendar?.today) return false;
    const parsed = calendarFactory(schema)
      ? await parseArguments(schema, saved.input, saved.calendar)
      : await parseArguments(schema, saved);
    request.abortSignal?.throwIfAborted();
    if (!parsed.success || approvalKey(parsed.data) !== approvalKey(JSON.parse(command.args))) return false;
    const args = structuredClone(parsed.data);
    const { preview } = await inspectAction(options, args, request);
    if (!preview || options.consume) return false;
    const previous = command.preview;
    if (previous.summary !== command.summary) return false;
    if (!previewMatches(previous, preview)) throw new RenewApproval(preview);
    await claim();
    if (request.abortSignal?.aborted || Date.now() >= command.expiresAt) return false;
    if (!available(options.enabled, request.context)) return false;
    start();
    const result = await options.execute(structuredClone(args), {
      ...request,
      idempotencyKey: command.interruptId,
      expectedVersion: preview.revision,
    });
    if (conflict(result)) {
      // A definitive zero-write response releases the claim even if refresh fails.
      let refreshed: ToolPreview | undefined;
      try {
        request.abortSignal?.throwIfAborted();
        refreshed = (await inspectAction(options, args, request)).preview;
      } catch {
        return false;
      }
      if (!refreshed) return false;
      throw new RenewApproval(refreshed);
    }
    return reply(result);
  });
  return action;
}

export function defineProposal<S extends ToolInput, Name extends string>(
  name: Name,
  description: string,
  schema: S,
  io: SchemaView = 'model',
) {
  const tool = defineTerminalTool(
    name,
    description,
    schema,
    args => ({
      status: 'proposed' as const,
      proposal: { name, args },
    }),
    undefined,
    io,
  );
  return { ...tool, presentation: true as const, execute: tracked(tool.execute) };
}
