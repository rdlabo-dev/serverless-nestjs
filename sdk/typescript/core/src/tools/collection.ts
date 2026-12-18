import { policy, runtime } from '../wasm.js';
import { available, requiresOwner } from './contract.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { ToolInput } from './input.js';
import type { CalendarOptions } from './calendar.js';
import {
  tool,
  publicOutput,
  previewPair,
  type PreviewPair,
  definitions,
  toolEntries,
  type ToolOperation,
} from './registry.js';
import { requirements } from './access.js';
import { approvedAction, deferredStart, receiptReviews } from './receipt.js';
import { approvalKey } from './confirmation.js';
import { previewRead, ToolKind } from './define.js';
import { inspectAction } from './preview.js';
import type { ToolContext } from '../types/tool.js';

export { needsOwner, requiresOwner } from './contract.js';

interface CatalogTool<C> extends ToolOperation<CatalogRequest<C>> {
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
}

interface Rule {
  name: string;
  kind: ToolKind.Read | ToolKind.Action;
  scopes?: readonly string[];
  description: string;
}

export interface CatalogTools<C> extends OwnedCatalog<CatalogRequest<C>> {
  readonly [name: string]: CatalogTool<C>;
}

export interface ScopedCatalog<C extends object> {
  tools: CatalogTools<C>;
  /** Full scopes for a visible operation that needs renewed consent. */
  inspect(name: string, services: C): readonly string[] | undefined;
  access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C>;
}

export interface CatalogOptions<C extends object> {
  calendar?(services: C): CalendarOptions;
  scope?<T>(context: C, work: () => Promise<T>): Promise<T>;
  grantedScopes?(services: C): readonly string[] | null;

  authorize(rule: Readonly<Rule>, input: Readonly<Record<string, unknown>>, context: C): Promise<void>;
}

export function ownedCatalog<C extends object>(
  registrations: {
    pair?: PreviewPair;
    name: string;
    tool: object;
    scopes: readonly string[] | undefined;
  }[],
  options: CatalogOptions<C>,
): ScopedCatalog<C> {
  if ('visible' in options || typeof options.authorize !== 'function')
    throw new TypeError('Use enabled and supply authorization for a scoped catalog');
  const tools: Record<string, ToolOperation<CatalogRequest<C>>> = Object.create(null);
  if ('defaultScopes' in options) throw new TypeError('Declare scopes on each delegated tool');
  const { grantedScopes } = options;
  const challenges = new Map<string, (services: C) => readonly string[] | undefined>();
  const scope = options.scope ?? (<T>(_: C, work: () => Promise<T>) => work());
  for (const { name, pair, tool: source, scopes } of registrations) {
    toolEntries({ [name]: source }, 'input');
    const definition = definitions.get(source)!;
    const { kind, title, description, inputSchema, paginate } = definition;
    if (definition.enabled === undefined) throw new TypeError('Declare enabled on scoped tool: ' + name);

    if (kind === 'proposal') throw new TypeError('Scoped catalogs require reads or actions');
    if ('consume' in definition) throw new TypeError('A scoped catalog already consumes the host receipt');
    if ('prepare' in definition) throw new TypeError('Use authorize to check the target');
    if (scopes !== undefined && (typeof grantedScopes !== 'function' || !Array.isArray(scopes)))
      throw new TypeError('Catalog scopes require a grantedScopes policy and a scope list');
    const rule = Object.freeze({
      name,
      kind,
      description,
      ...(scopes !== undefined && { scopes: scopes.length ? requirements(scopes) : Object.freeze([]) }),
    });
    function evaluate(services: C, canApprove: boolean) {
      const grants = grantedScopes === undefined ? null : grantedScopes(services);
      if (grants !== null && !Array.isArray(grants)) throw new TypeError('Invalid granted scopes');
      const scoped = grants !== null ? runtime() : undefined;
      const core = scoped ? scoped.core : policy();
      if (scoped) for (const key of grants!) core.granted_scope(scoped.id(key));
      const unavailable = Boolean(core.approval_unavailable(kind === 'action', canApprove));
      const visible = (!unavailable || grantedScopes !== undefined) && available(definition.enabled, services);
      const missing = !!scoped && !!rule.scopes?.some(key => !core.in_scope(scoped.id(key)));
      const allowed = Boolean(
        core.catalog_access(visible, unavailable, grants !== null, rule.scopes !== undefined, missing),
      );
      return { allowed, challenge: visible && missing ? rule.scopes : undefined };
    }
    if (rule.scopes?.length) challenges.set(name, services => evaluate(services, false).challenge);
    const enabled = ({ services, approve }: CatalogRequest<C>) =>
      evaluate(services, typeof approve === 'function').allowed;
    type Input = StandardSchemaV1.InferOutput<ToolInput>;
    async function check(input: Input, request: ToolContext<CatalogRequest<C>>) {
      if (!enabled(request.context)) throw new Error('Operation not permitted');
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
      tools[name] = paginate
        ? tool({ kind: ToolKind.Read, title, description, inputSchema, enabled, execute, paginate: true })
        : tool({
            kind: ToolKind.Read,
            title,
            description,
            inputSchema,
            enabled,
            execute,
            [previewRead]: definition[previewRead],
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
              if (!evaluate(services, typeof approve === 'function').allowed)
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
  }
  return {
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
    inspect: (name, services) => challenges.get(name)?.(services),
    access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C> {
      const context = Object.freeze({ services, approve, [requiresOwner]: true as const });
      return {
        context,
        ...(options.calendar && { calendar: options.calendar(services) }),
      };
    },
  };
}
