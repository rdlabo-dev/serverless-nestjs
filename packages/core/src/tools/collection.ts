import { checkedOutput, projectOutput, type Projection } from './output.js';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { ToolInput, ArgumentsOf } from './input.js';
import type { CalendarOptions } from './calendar.js';
import { bindTools, requirements, tool, type ToolOperation } from './registry.js';
import { approvedAction } from './receipt.js';
import { deferredStart, type ToolContext } from './terminal.js';

export const requiresOwner = Symbol.for('@agent-inside/catalog-owner');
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

interface Rule<P> {
  name: string;
  kind: 'read' | 'action';
  permission: P;
  /** Additional delegated permissions. Omit to exclude from restricted connections. */
  scopes?: readonly string[];
  description: string;
}

// These policies belong to other builders. A spread must not silently drop them.
const unsupported = ['permissions', 'approve', 'needsApproval', 'constraints', 'reconcile'] as const;
type Definition<P> = Rule<P> & { [K in (typeof unsupported)[number]]?: never };

type CatalogRead<C, P, S extends ToolInput, R, Value = R, Raw = unknown> = Definition<P> & {
  kind: 'read';
  /** Page model-facing JSON while keeping the trusted catalog.read result intact. */
  paginate?: boolean;
  inputSchema: S;
  execute(input: ArgumentsOf<S>, context: C): Promise<R & NoInfer<Raw>>;
  prepare?: never;
  toModelOutput?: never;
  reply?: never;
  outputSchema?: StandardSchemaV1<Raw, Value>;
};

type ReadValue<D extends { execute: (...args: never[]) => unknown; outputSchema?: StandardSchemaV1 }> =
  D extends { outputSchema: infer Schema extends StandardSchemaV1 }
    ? StandardSchemaV1.InferOutput<Schema>
    : Awaited<ReturnType<D['execute']>> |
      ('outputSchema' extends keyof D ? StandardSchemaV1.InferOutput<NonNullable<D['outputSchema']>> : never);

type CatalogAction<C, P, S extends ToolInput, R, Raw> = Definition<P> & {
  inputSchema: S;
  kind: 'action';
  reply?: (result: R) => string;
  paginate?: never;
} & Projection<R, Raw> & (
  | { execute(input: ArgumentsOf<S>, context: C, key: string): Promise<R>; prepare?: never }
  | {
      execute?: never;
      /** Read-only checks. Return the write to run after a fresh check. */
      prepare(input: ArgumentsOf<S>, context: C): Promise<(key: string) => Promise<R>>;
    }
);

export interface RegisterTool<C extends object, P extends string> {
  <S extends ToolInput, R, Value = R, Raw = unknown>(definition: CatalogRead<C, P, S, R, Value, Raw>): void;
  <S extends ToolInput, R, Raw = unknown>(definition: CatalogAction<C, P, S, R, Raw>): void;
}

export interface CatalogTools<C> extends OwnedCatalog<CatalogRequest<C>> {
  readonly [name: string]: CatalogTool<C>;
}

export interface ToolCatalog<C, P> {
  /** Trusted discovery only. Never forward the full catalog to an untrusted caller. */
  inspect(services: C, canApprove: boolean): readonly {
    rule: Readonly<Rule<P>>;
    allowed: boolean;
    visible: boolean;
    approvalUnavailable: boolean;
    missingScopes: readonly string[] | null;
  }[];
  /** Invoke only an exact registered read. Actions cannot be called through this method. */
  read<D extends CatalogRead<C, P, ToolInput, unknown>>(
    definition: D,
    input: StandardSchemaV1.InferInput<D['inputSchema']>,
    services: C,
    signal?: AbortSignal,
  ): Promise<NonNullable<ReadValue<D>> | null>;
  tools: CatalogTools<C>;
  rules: readonly Rule<P>[];
  access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C>;
}

/** Bind schemas once. Visibility is a discovery filter, authorization runs again on the validated target. */
export function createToolCatalog<C extends object, P extends string>(options: {
  /** Resolve the business calendar from the current host context on each request. */
  calendar?(services: C): CalendarOptions;
  register: readonly ((add: RegisterTool<C, P>) => void)[];
  /** Request-local transaction or consistent read context for validation and business execution. */
  scope?<T>(context: C, work: () => Promise<T>): Promise<T>;
  /** Return null only for an explicitly unrestricted session. */
  grantedScopes?(services: C): readonly string[] | null;
  /** Opt in to delegating unannotated tools by kind, including new registrations. */
  defaultScopes?: Readonly<Partial<Record<'read' | 'action', readonly string[]>>>;
  visible(rule: Readonly<Rule<P>>, context: C): boolean;
  authorize(rule: Readonly<Rule<P>>, input: Readonly<Record<string, unknown>>, context: C): Promise<void>;
}): ToolCatalog<C, P> {
  const tools: Record<string, ToolOperation<CatalogRequest<C>, false>> = Object.create(null);
  const rules: Rule<P>[] = [];
  const reads = new WeakMap<object, (args: unknown, services: C, signal?: AbortSignal) => Promise<unknown>>();
  const { grantedScopes } = options;
  const granted = (services: C) => {
    const scopes = grantedScopes === undefined ? null : grantedScopes(services);
    if (scopes !== null && !Array.isArray(scopes)) throw new TypeError('Invalid granted scopes');
    return scopes === null ? null : new Set(scopes);
  };
  const decide = (rule: Rule<P>, services: C, canApprove: boolean, scopes: Set<string> | null) => {
    const approvalUnavailable = rule.kind === 'action' && canApprove !== true;
    const missingScopes = scopes === null ? [] : rule.scopes?.filter(name => !scopes.has(name)) ?? null;
    // Existing catalogs may only evaluate actions when an approval path exists.
    const visible = (!approvalUnavailable || grantedScopes !== undefined) && options.visible(rule, services) === true;
    return {
      rule, visible, approvalUnavailable, missingScopes,
      allowed: visible && !approvalUnavailable && missingScopes?.length === 0,
    };
  };
  const inspect = (services: C, canApprove: boolean) => {
    const scopes = granted(services);
    return rules.map(rule => decide(rule, services, canApprove, scopes));
  };
  const scope = options.scope ?? (<T>(_: C, work: () => Promise<T>) => work());
  const add = <S extends ToolInput, R, Value, Raw>(
    definition: CatalogRead<C, P, S, R, Value, Raw> | CatalogAction<C, P, S, R, Raw>,
  ) => {
    const { name, kind, permission, description, inputSchema, paginate } = definition;
    if (kind !== 'read' && kind !== 'action') throw new TypeError('Unsupported tool kind');
    if (!name.trim() || Object.hasOwn(tools, name)) throw new TypeError('Expected a unique tool name');
    if ('paginate' in definition && (kind !== 'read' || typeof paginate !== 'boolean'))
      throw new TypeError('Only reads can paginate');
    for (const key of unsupported) {
      if (key in definition) throw new TypeError('Unsupported catalog option ' + key + ' on ' + name);
    }
    const scopes = definition.scopes === undefined ? options.defaultScopes?.[kind] : definition.scopes;
    if (scopes !== undefined && (typeof grantedScopes !== 'function' || !Array.isArray(scopes)))
      throw new TypeError('Catalog scopes require a grantedScopes policy and a scope list');
    const rule = Object.freeze({
      name, kind, permission, description,
      ...(scopes !== undefined && { scopes: scopes.length ? requirements(scopes) : Object.freeze([]) }),
    });
    type Input = ArgumentsOf<typeof inputSchema>;
    const check = async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
      const { services, approve } = request.context;
      if (!decide(rule, services, typeof approve === 'function', granted(services)).allowed)
        throw new Error('Operation not permitted');
      const decision = await options.authorize(rule, structuredClone(input) as Record<string, unknown>, request.context.services);
      if (decision !== undefined) throw new TypeError('authorize must throw on denial and return nothing on success');
      request.abortSignal?.throwIfAborted();
    };
    if (kind === 'read') {
      if ('prepare' in definition || 'toModelOutput' in definition || 'reply' in definition)
        throw new TypeError('Only catalog actions support prepare or toModelOutput or reply');
      const { execute: handler, outputSchema } = definition;
      if (typeof handler !== 'function') throw new TypeError('Catalog reads require an execute function');
      const readHandler = handler.bind(definition);
      const lookup = outputSchema ? checkedOutput(outputSchema, readHandler) : readHandler;
      const execute = (input: Input, request: ToolContext<CatalogRequest<C>>) =>
        scope(request.context.services, async () => {
          await check(input, request);
          return (await lookup(input, request.context.services)) ?? null;
        });
      const read = tool({ kind: 'read', description, inputSchema, execute });
      tools[name] = paginate
        ? tool({ kind: 'read', description, inputSchema, execute, paginate: true })
        : read;
      // Trusted composition uses the original schema and the same authorization boundary.
      const bindRead = () => bindTools<CatalogRequest<C>>({ [name]: read })[0]!;
      let bound: ReturnType<typeof bindRead> | undefined;
      reads.set(definition, async (args, services, abortSignal) => {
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
      const { prepare: preflight, execute } = definition;
      if (('execute' in definition) === ('prepare' in definition) ||
          typeof ('prepare' in definition ? preflight : execute) !== 'function')
        throw new TypeError('Catalog actions require exactly one function, execute or prepare');
      const prepare = async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
        await check(input, request);
        const write = preflight
          ? await preflight.call(definition, input, request.context.services)
          : (key: string) => execute.call(definition, input, request.context.services, key);
        request.abortSignal?.throwIfAborted();
        return write;
      };
      const action = approvedAction(
        async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
          return scope(request.context.services, async () => {
            await prepare(structuredClone(input), request);
            deferredStart.set(request, {});
            return request.context.approve?.(name, input, description);
          });
        },
        async (input, key, request) => {
          return scope(request.context.services, async () => {
            const write = await prepare(input, request);
            deferredStart.get(request)?.notify?.();
            request.abortSignal?.throwIfAborted();
            return write(key);
          });
        },
      );
      const project = projectOutput(definition);
      tools[name] = tool({
        kind: 'action',
        description,
        inputSchema,
        ...action,
        ...(definition.reply && { reply: definition.reply }),
        ...(project && { toModelOutput: project }),
      });
    }
    rules.push(rule);
  };
  for (const register of options.register) {
    const result: unknown = register(add);
    if (result instanceof Promise) {
      void result.catch(() => {});
      throw new TypeError('Register tools synchronously');
    }
  }
  return {
    /** A trusted host can invoke only the exact registered read, never an action or a look-alike. */
    async read<D extends CatalogRead<C, P, ToolInput, unknown>>(
      definition: D,
      input: StandardSchemaV1.InferInput<D['inputSchema']>,
      services: C,
      signal?: AbortSignal,
    ): Promise<NonNullable<ReadValue<D>> | null> {
      const invoke = reads.get(definition);
      if (!invoke) throw new TypeError('Expected a registered read');
      return (await invoke(input, services, signal)) as NonNullable<ReadValue<D>> | null;
    },
    tools: Object.freeze(Object.assign(
      Object.fromEntries<CatalogTool<C>>(
        Object.entries(tools).map(
          ([name, operation]) =>
            [name, Object.freeze({ ...operation, [requiresOwner]: true as const })] as const,
        ),
      ),
      { [requiresOwner]: (_context: CatalogRequest<C>) => {} },
    )),
    rules: Object.freeze(rules),
    inspect,
    access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C> {
      const context = Object.freeze({ services, approve, [requiresOwner]: true as const });
      return {
        context,
        ...(options.calendar && { calendar: options.calendar(services) }),
        allowedTools: inspect(services, typeof approve === 'function').filter(entry => entry.allowed).map(entry => entry.rule.name),
      };
    },
  };
}
