import type { z } from 'zod';
import { tool, type ToolOperation } from './registry.js';
import { approvedAction } from './receipt.js';
import type { ToolContext, ActionProjection } from './terminal.js';

interface CatalogRequest<C> {
  services: C;
  approve: ((name: string, input: unknown, description: string) => Promise<string | undefined>) | undefined;
}

interface Rule<P> {
  name: string;
  kind: 'read' | 'action';
  permission: P;
  description: string;
}

export type RegisterTool<C extends object, P extends string> = <S extends z.ZodObject, R>(
  definition: Rule<P> & { inputSchema: S } & (
      | { kind: 'read'; execute(input: z.output<S>, context: C): Promise<R>; toModelOutput?: never }
      | ({
          kind: 'action';
          toModelOutput?: ActionProjection<R>;
        } & (
          | { execute(input: z.output<S>, context: C, key: string): Promise<R>; prepare?: never }
          | {
              execute?: never; /** Read-only checks; return the write to run after a fresh check. */
              prepare(input: z.output<S>, context: C): Promise<(key: string) => Promise<R>>;
            }
        ))
    ),
) => void;

/** Bind schemas once. Visibility is a discovery filter, authorization runs again on the validated target. */
export function createToolCatalog<C extends object, P extends string>(options: {
  register: readonly ((add: RegisterTool<C, P>) => void)[];
  /** Request-local transaction or consistent read context for validation and business execution. */
  scope?<T>(context: C, work: () => Promise<T>): Promise<T>;
  visible(rule: Readonly<Rule<P>>, context: C): boolean;
  authorize(rule: Readonly<Rule<P>>, input: Readonly<Record<string, unknown>>, context: C): Promise<void>;
}) {
  const tools: Record<string, ToolOperation<CatalogRequest<C>, false>> = Object.create(null);
  const rules: Rule<P>[] = [];
  const visible = (rule: Rule<P>, context: CatalogRequest<C>) =>
    (rule.kind === 'read' || typeof context.approve === 'function') &&
    options.visible(rule, context.services) === true;
  const scope = options.scope ?? (<T>(_: C, work: () => Promise<T>) => work());
  const add: RegisterTool<C, P> = (definition) => {
    const { name, kind, permission, description, inputSchema } = definition;
    if (kind !== 'read' && kind !== 'action') throw new TypeError('Unsupported tool kind');
    if (!name.trim() || Object.hasOwn(tools, name)) throw new TypeError('Expected a unique tool name');
    const rule = Object.freeze({ name, kind, permission, description });
    rules.push(rule);
    type Input = z.output<typeof inputSchema>;
    const check = async (input: Input, request: ToolContext<CatalogRequest<C>>) => {
      if (!visible(rule, request.context)) throw new Error('Operation not permitted');
      await options.authorize(rule, structuredClone(input), request.context.services);
      request.abortSignal?.throwIfAborted();
    };
    if (definition.kind === 'read') {
      tools[name] = tool({
        kind: 'read',
        description,
        inputSchema,
        async execute(input, request: ToolContext<CatalogRequest<C>>) {
          return scope(request.context.services, async () => {
            await check(input, request);
            return (await definition.execute(input, request.context.services)) ?? null;
          });
        },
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
            return request.context.approve?.(name, input, description);
          });
        },
        async (input, key, request) => {
          return scope(request.context.services, async () => {
            const write = await prepare(input, request);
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
    tools: Object.freeze(tools),
    rules: Object.freeze(rules),
    access(services: C, approve?: CatalogRequest<C>['approve']) {
      const context = Object.freeze({ services, approve });
      return {
        context,
        allowedTools: rules.filter((rule) => visible(rule, context)).map((rule) => rule.name),
      };
    },
  };
}
