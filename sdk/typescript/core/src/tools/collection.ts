import { policy, runtime } from '../wasm.js';
import { available, type Availability, requiresOwner } from './contract.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { ToolInput } from './input.js';
import type { CalendarOptions } from './calendar.js';
import { bindTools } from './binding.js';
import {
  tool,
  publicOutput,
  previewPair,
  type PreviewPair,
  definitions,
  toolEntries,
  type PortableRead,
  type ToolOperation,
} from './registry.js';
import { requirements } from './access.js';
import { approvedAction, deferredStart, receiptReviews } from './receipt.js';
import { approvalKey } from './confirmation.js';
import { previewRead, ToolKind } from './define.js';
import { inspectAction } from './preview.js';
import type { ToolContext } from '../types/tool.js';

export { needsOwner, requiresOwner } from './contract.js';

interface CatalogTool<C> extends ToolOperation<CatalogRequest<C>, false> {
  readonly [requiresOwner]: true;
}
export interface OwnedCatalog<C> {
  readonly [requiresOwner]: (context: C) => void;
}
export interface CatalogRequest<C> {
  readonly [requiresOwner]: true;
  services: C;
  approve: ((name: string, input: unknown, description: string) => Promise<string | undefined>) | undefined;
}

export interface CatalogAccess<C> {
  calendar?: CalendarOptions;
  context: Readonly<CatalogRequest<C>>;
  allowedTools: string[];
}

interface Rule {
  name: string;
  kind: ToolKind.Read | ToolKind.Action;
  permissions: readonly string[];
  scopes?: readonly string[];
  description: string;
}

export interface CatalogTools<C> extends OwnedCatalog<CatalogRequest<C>> {
  readonly [name: string]: CatalogTool<C>;
}

type ReadInput<D> =
  D extends PortableRead<never, unknown, false, infer S, unknown> ? StandardSchemaV1.InferInput<S> : never;
type ReadValue<D> = D extends PortableRead<never, unknown, false, ToolInput, infer V> ? NonNullable<V> : never;

export interface ScopedCatalog<C extends object> {
  read<D extends PortableRead<C, unknown, false, ToolInput, unknown>>(
    definition: D,
    input: ReadInput<D>,
    services: C,
    signal?: AbortSignal,
  ): Promise<ReadValue<D> | null>;
  tools: CatalogTools<C>;
  rules: readonly Rule[];
  /** Host-only diagnostics. Never expose the raw catalog to a caller. */
  inspect(
    services: C,
    canApprove: boolean,
  ): readonly {
    rule: Readonly<Rule>;
    allowed: boolean;
    visible: boolean;
    approvalUnavailable: boolean;
    missingScopes: readonly string[] | null;
  }[];
  access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C>;
}

export interface CatalogOptions<C extends object> {
  calendar?(services: C): CalendarOptions;
  scope?<T>(context: C, work: () => Promise<T>): Promise<T>;
  grantedScopes?(services: C): readonly string[] | null;
  defaultScopes?: Readonly<Partial<Record<'read' | 'action', readonly string[]>>>;
  visible(rule: Readonly<Rule>, context: C): boolean;
  authorize(rule: Readonly<Rule>, input: Readonly<Record<string, unknown>>, context: C): Promise<void>;
}

export function ownedCatalog<C extends object>(
  registrations: {
    pair?: PreviewPair;
    name: string;
    tool: object;
    scopes: readonly string[] | undefined;
    permissions: readonly string[];
  }[],
  options: CatalogOptions<C>,
): ScopedCatalog<C> {
  if (typeof options.visible !== 'function' || typeof options.authorize !== 'function')
    throw new TypeError('Supply visibility and authorization for a scoped catalog');
  const tools: Record<string, ToolOperation<CatalogRequest<C>, false>> = Object.create(null);
  const rules: Rule[] = [];
  const availability = new Map<string, Availability>();
  const reads = new WeakMap<object, (args: unknown, services: C, signal?: AbortSignal) => Promise<unknown>>();
  const { grantedScopes, defaultScopes } = options;
  if (defaultScopes !== undefined && typeof grantedScopes !== 'function')
    throw new TypeError('Catalog defaults require a grantedScopes policy');
  function evaluate(services: C, canApprove: boolean) {
    const scopes = grantedScopes === undefined ? null : grantedScopes(services);
    if (scopes !== null && !Array.isArray(scopes)) throw new TypeError('Invalid granted scopes');
    const scoped = scopes !== null ? runtime() : undefined;
    const core = scoped ? scoped.core : policy();
    if (scoped) for (const key of scopes!) core.granted_scope(scoped.id(key));
    return (rule: Rule) => {
      const approvalUnavailable = Boolean(core.approval_unavailable(rule.kind === 'action', canApprove === true));
      const visible =
        (!approvalUnavailable || grantedScopes !== undefined) &&
        options.visible(rule, services) === true &&
        available(availability.get(rule.name), services);
      const missingScopes = scoped ? (rule.scopes?.filter(key => !core.in_scope(scoped.id(key))) ?? null) : [];
      const allowed = Boolean(
        core.catalog_access(
          visible,
          approvalUnavailable,
          scopes !== null,
          rule.scopes !== undefined,
          Boolean(missingScopes?.length),
        ),
      );
      return { rule, visible, approvalUnavailable, missingScopes, allowed };
    };
  }
  const inspect = (services: C, canApprove: boolean) => rules.map(evaluate(services, canApprove));
  const scope = options.scope ?? (<T>(_: C, work: () => Promise<T>) => work());
  for (const { name, pair, tool: source, permissions, scopes: declared } of registrations) {
    toolEntries({ [name]: source }, 'input');
    const definition = definitions.get(source)!;
    const { kind, title, description, inputSchema, paginate } = definition;
    const enabled =
      definition.enabled === undefined
        ? undefined
        : ({ services }: CatalogRequest<C>) => available(definition.enabled, services);
    if (definition.enabled !== undefined) availability.set(name, definition.enabled);
    if (kind === 'proposal') throw new TypeError('Scoped catalogs require reads or actions');
    if ('consume' in definition) throw new TypeError('A scoped catalog already consumes the host receipt');
    if ('prepare' in definition) throw new TypeError('Use authorize to check the target');
    if (kind === 'read' && reads.has(source)) throw new TypeError('A direct read requires a unique registration');
    const scopes = declared === undefined ? defaultScopes?.[kind] : declared;
    if (scopes !== undefined && (typeof grantedScopes !== 'function' || !Array.isArray(scopes)))
      throw new TypeError('Catalog scopes require a grantedScopes policy and a scope list');
    const rule = Object.freeze({
      name,
      kind,
      permissions,
      description,
      ...(scopes !== undefined && { scopes: scopes.length ? requirements(scopes) : Object.freeze([]) }),
    });
    type Input = StandardSchemaV1.InferOutput<ToolInput>;
    async function check(input: Input, request: ToolContext<CatalogRequest<C>>) {
      if (!evaluate(request.context.services, typeof request.context.approve === 'function')(rule).allowed)
        throw new Error('Operation not permitted');
      const decision = await options.authorize(
        rule,
        structuredClone(input) as Record<string, unknown>,
        request.context.services,
      );
      if (decision !== undefined) throw new TypeError('authorize must throw on denial and return nothing on success');
      request.abortSignal?.throwIfAborted();
    }
    if (kind === 'read') {
      const lookup = definition.execute;
      function execute(input: Input, request: ToolContext<CatalogRequest<C>>) {
        return scope(request.context.services, async () => {
          await check(input, request);
          return (await lookup(input, { ...request, context: request.context.services })) ?? null;
        });
      }
      const read = tool({
        kind: ToolKind.Read,
        title,
        description,
        inputSchema,
        enabled,
        execute,
        [previewRead]: definition[previewRead],
      });
      tools[name] = paginate
        ? tool({ kind: ToolKind.Read, title, description, inputSchema, enabled, execute, paginate: true })
        : read;
      // Trusted composition uses the original schema and the same authorization boundary.
      const bindRead = () => bindTools<CatalogRequest<C>>({ [name]: read })[0]!;
      let bound: ReturnType<typeof bindRead> | undefined;
      reads.set(source, async (args, services, abortSignal) => {
        bound ??= bindRead();
        const result = await bound.execute(args, {
          context: { services, approve: undefined, [requiresOwner]: true },
          calendar: options.calendar?.(services),
          abortSignal,
        });
        if (result === undefined) throw new TypeError('Invalid tool arguments');
        return result;
      });
    } else {
      const authorize = async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
        await check(input, request);
        const { toolCallId, abortSignal, progress } = request;
        return inspectAction(definition, input, {
          context: request.context.services,
          toolCallId,
          abortSignal,
          progress,
        });
      };
      // approvedAction shares this private dispatch marker across its two invocation copies.
      type Dispatch = { notify?: () => void; preview?: string };
      const action = approvedAction(
        async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
          return scope(request.context.services, async () => {
            const { requirement, preview } = await authorize(input, request);
            if (requirement === 'required') return;
            if (preview) {
              await check(input, request);
              const review = receiptReviews.get(request);
              if (review) {
                if (!(await review(preview))) return;
                await check(input, request);
              }
            }
            const dispatch: Dispatch = { preview: preview && approvalKey(preview) };
            deferredStart.set(request, dispatch);
            return request.context.approve?.(name, input, title ? title + ' — ' + description : description);
          });
        },
        async (input, key, request) => {
          return scope(request.context.services, async () => {
            const { requirement, preview } = await authorize(input, request);
            const dispatch: Dispatch | undefined = deferredStart.get(request);
            if (!dispatch || requirement === 'required') throw new Error('Operation not permitted');
            if (dispatch.preview !== (preview && approvalKey(preview))) throw new Error('Operation not permitted');
            if (preview) await check(input, request);
            dispatch.notify?.();
            request.abortSignal?.throwIfAborted();
            return definition.execute(input, {
              ...request,
              context: request.context.services,
              idempotencyKey: key,
              expectedVersion: preview?.revision,
            });
          });
        },
      );
      const { toModelOutput: project, reconcile } = definition;
      tools[name] = tool({
        kind: ToolKind.Action,
        enabled,
        title,
        description,
        inputSchema,
        ...action,
        ...(reconcile && {
          reconcile: (request: Parameters<typeof reconcile>[0] & { context: CatalogRequest<C> }) =>
            scope(request.context.services, async () => {
              const { services, approve } = request.context;
              if (!evaluate(services, typeof approve === 'function')(rule).allowed)
                throw new Error('Operation not permitted');
              return reconcile({ ...request, context: services });
            }),
        }),
        ...(definition.reply && { reply: definition.reply }),
        ...(project && { toModelOutput: project }),
      });
    }
    const output = (source as ToolOperation)[publicOutput];
    if (output || pair)
      tools[name] = Object.freeze({
        ...tools[name]!,
        [publicOutput]: output,
        ...(pair && { [previewPair]: pair }),
      });
    rules.push(rule);
  }
  return {
    async read<D extends PortableRead<C, unknown, false, ToolInput, unknown>>(
      definition: D,
      input: ReadInput<D>,
      services: C,
      signal?: AbortSignal,
    ): Promise<ReadValue<D> | null> {
      const invoke = reads.get(definition);
      if (!invoke) throw new TypeError('Expected a registered read');
      return (await invoke(input, services, signal)) as ReadValue<D> | null;
    },
    tools: Object.freeze(
      Object.assign(
        Object.fromEntries<CatalogTool<C>>(
          Object.entries(tools).map(
            ([name, operation]) => [name, Object.freeze({ ...operation, [requiresOwner]: true as const })] as const,
          ),
        ),
        { [requiresOwner](_context: CatalogRequest<C>) {} },
      ),
    ),
    rules: Object.freeze(rules),
    inspect,
    access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C> {
      const context = Object.freeze({ services, approve, [requiresOwner]: true as const });
      return {
        context,
        ...(options.calendar && { calendar: options.calendar(services) }),
        allowedTools: inspect(services, typeof approve === 'function')
          .filter(entry => entry.allowed)
          .map(entry => entry.rule.name),
      };
    },
  };
}
