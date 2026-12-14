import { z } from 'zod';
import { pageToolResult, pageCursor } from './result-page.js';
import { bindTools, tool, type ToolOperation } from './registry.js';
import { approvedAction } from './receipt.js';
import { deferredStart, type ToolContext, type ActionProjection } from './terminal.js';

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
  context: Readonly<CatalogRequest<C>>;
  allowedTools: string[];
}

interface Rule<P> {
  name: string;
  kind: 'read' | 'action';
  permission: P;
  description: string;
}

type CatalogRead<C, P, S extends z.ZodObject, R> = Rule<P> & {
  kind: 'read';
  /** Page model-facing JSON while keeping the trusted catalog.read result intact. */
  paginate?: boolean;
  inputSchema: S;
  execute(input: z.output<S>, context: C): Promise<R>;
  toModelOutput?: never;
};

export type RegisterTool<C extends object, P extends string> = <S extends z.ZodObject, R>(
  definition:
    | CatalogRead<C, P, S, R>
    | (Rule<P> & {
        inputSchema: S;
        kind: 'action';
        toModelOutput?: ActionProjection<R>;
      } & (
          | { execute(input: z.output<S>, context: C, key: string): Promise<R>; prepare?: never }
          | {
              execute?: never; /** Read-only checks; return the write to run after a fresh check. */
              prepare(input: z.output<S>, context: C): Promise<(key: string) => Promise<R>>;
            }
        )),
) => void;

export interface CatalogTools<C> extends OwnedCatalog<CatalogRequest<C>> {
  readonly [name: string]: CatalogTool<C>;
}

export interface ToolCatalog<C, P> {
  /** Invoke only an exact registered read. Actions cannot be called through this method. */
  read<S extends z.ZodObject, R>(
    definition: CatalogRead<C, P, S, R>,
    input: z.input<NoInfer<S>>,
    services: C,
    signal?: AbortSignal,
  ): Promise<NonNullable<R> | null>;
  tools: CatalogTools<C>;
  rules: readonly Rule<P>[];
  access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C>;
}

/** Bind schemas once. Visibility is a discovery filter, authorization runs again on the validated target. */
export function createToolCatalog<C extends object, P extends string>(options: {
  register: readonly ((add: RegisterTool<C, P>) => void)[];
  /** Request-local transaction or consistent read context for validation and business execution. */
  scope?<T>(context: C, work: () => Promise<T>): Promise<T>;
  visible(rule: Readonly<Rule<P>>, context: C): boolean;
  authorize(rule: Readonly<Rule<P>>, input: Readonly<Record<string, unknown>>, context: C): Promise<void>;
}): ToolCatalog<C, P> {
  const tools: Record<string, ToolOperation<CatalogRequest<C>, false>> = Object.create(null);
  const rules: Rule<P>[] = [];
  const reads = new WeakMap<object, (args: unknown, services: C, signal?: AbortSignal) => Promise<unknown>>();
  const visible = (rule: Rule<P>, context: CatalogRequest<C>) =>
    (rule.kind === 'read' || typeof context.approve === 'function') &&
    options.visible(rule, context.services) === true;
  const scope = options.scope ?? (<T>(_: C, work: () => Promise<T>) => work());
  const add: RegisterTool<C, P> = (definition) => {
    const { name, kind, permission, description, inputSchema } = definition;
    if (kind !== 'read' && kind !== 'action') throw new TypeError('Unsupported tool kind');
    if (!name.trim() || Object.hasOwn(tools, name)) throw new TypeError('Expected a unique tool name');
    if ('paginate' in definition && (kind !== 'read' || typeof definition.paginate !== 'boolean'))
      throw new TypeError('Only reads can paginate');
    const rule = Object.freeze({ name, kind, permission, description });
    rules.push(rule);
    type Input = z.output<typeof inputSchema>;
    const check = async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
      if (!visible(rule, request.context)) throw new Error('Operation not permitted');
      await options.authorize(rule, structuredClone(input), request.context.services);
      request.abortSignal?.throwIfAborted();
    };
    if (definition.kind === 'read') {
      const execute = (input: Input, request: ToolContext<CatalogRequest<C>>) =>
        scope(request.context.services, async () => {
          await check(input, request);
          return (await definition.execute(input, request.context.services)) ?? null;
        });
      const read = tool({ kind: 'read', description, inputSchema, execute });
      if (definition.paginate) {
        if ('cursor' in inputSchema.shape) throw new TypeError('Use either paginate or a native cursor');
        // Object-wide checks must never see transport fields. Field checks and
        // transforms still run once, on the shared schema.
        if (inputSchema.def.checks?.length || (inputSchema.def.catchall && !(inputSchema.def.catchall instanceof z.ZodNever)))
          throw new TypeError('Use explicit paging for object-wide checks or open schemas');
        tools[name] = tool({
          kind: 'read',
          description,
          inputSchema: inputSchema.safeExtend({ cursor: pageCursor }),
          async execute({ cursor, ...args }, request: ToolContext<CatalogRequest<C>>) {
            // safeExtend validated all original fields and the reserved cursor cannot shadow them.
            return pageToolResult(await execute(args as Input, request), typeof cursor === 'string' ? cursor : null);
          },
        });
      } else tools[name] = read;
      // Trusted composition uses the original schema and the same authorization boundary.
      const bindRead = () => bindTools<CatalogRequest<C>>({ [name]: read })[0]!;
      let bound: ReturnType<typeof bindRead> | undefined;
      reads.set(definition, async (args, services, abortSignal) => {
        bound ??= bindRead();
        const result = await bound.execute(args, { context: { services, approve: undefined, [requiresOwner]: true }, abortSignal });
        if (result === undefined) throw new TypeError('Invalid tool arguments');
        return result;
      });
    } else {
      const prepare = async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
        await check(input, request);
        const write = definition.prepare
          ? await definition.prepare(input, request.context.services)
          : (key: string) => definition.execute(input, request.context.services, key);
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
      tools[name] = tool({
        kind: 'action',
        description,
        inputSchema,
        ...action,
        ...(definition.toModelOutput && { toModelOutput: definition.toModelOutput }),
      });
    }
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
    async read<S extends z.ZodObject, R>(
      definition: CatalogRead<C, P, S, R>,
      input: z.input<NoInfer<S>>,
      services: C,
      signal?: AbortSignal,
    ): Promise<NonNullable<R> | null> {
      const invoke = reads.get(definition);
      if (!invoke) throw new TypeError('Expected a registered read');
      return (await invoke(input, services, signal)) as NonNullable<R> | null;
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
    access(services: C, approve?: CatalogRequest<C>['approve']): CatalogAccess<C> {
      const context = Object.freeze({ services, approve, [requiresOwner]: true as const });
      return {
        context,
        allowedTools: rules.filter((rule) => visible(rule, context)).map((rule) => rule.name),
      };
    },
  };
}
