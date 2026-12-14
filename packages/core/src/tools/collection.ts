import type { z } from 'zod';
import { tool, type ToolOperation } from './registry.js';
import { approvedAction } from './receipt.js';
import type { ToolContext, ActionProjection } from './terminal.js';

interface Rule<P> {
  name: string;
  kind: 'read' | 'action';
  permission: P;
  description: string;
}

export type RegisterTool<C extends object, P extends string> = <S extends z.ZodObject, R>(
  definition: Rule<P> & { inputSchema: S } & (
      | { kind: 'read'; execute(input: z.output<S>, context: C): Promise<R>; toModelOutput?: never }
      | {
          kind: 'action';
          execute(input: z.output<S>, context: C, key: string): Promise<R>;
          toModelOutput?: ActionProjection<R>;
        }
    ),
) => void;

/** Bind schemas once. Visibility is a discovery filter, authorization runs again on the validated target. */
export function createToolCatalog<C extends object, P extends string>(options: {
  register: readonly ((add: RegisterTool<C, P>) => void)[];
  /** Request-local transaction or consistent read context for validation and business execution. */
  scope?<T>(context: C, work: () => Promise<T>): Promise<T>;
  visible(rule: Readonly<Rule<P>>, context: C): boolean;
  authorize(rule: Readonly<Rule<P>>, input: Readonly<Record<string, unknown>>, context: C): Promise<void>;
  approve?(
    rule: Readonly<Rule<P>>,
    input: Readonly<Record<string, unknown>>,
    context: C,
  ): Promise<string | undefined>;
}) {
  const tools: Record<string, ToolOperation<C extends object ? C : object, false>> = Object.create(null);
  const rules: Rule<P>[] = [];
  const visible = (rule: Rule<P>, context: C) =>
    (rule.kind === 'read' || !!options.approve) && options.visible(rule, context) === true;
  const scope = options.scope ?? (<T>(_: C, work: () => Promise<T>) => work());
  const add: RegisterTool<C, P> = (definition) => {
    const { name, kind, permission, description, inputSchema } = definition;
    if (kind !== 'read' && kind !== 'action') throw new TypeError('Unsupported tool kind');
    if (!name.trim() || Object.hasOwn(tools, name)) throw new TypeError('Expected a unique tool name');
    const rule = Object.freeze({ name, kind, permission, description });
    rules.push(rule);
    type Input = z.output<typeof inputSchema>;
    const check = async (input: Input, request: ToolContext<C>) => {
      if (!visible(rule, request.context)) throw new Error('Operation not permitted');
      await options.authorize(rule, structuredClone(input), request.context);
      request.abortSignal?.throwIfAborted();
    };
    if (definition.kind === 'read') {
      tools[name] = tool({
        kind: 'read',
        description,
        inputSchema,
        async execute(input, request: ToolContext<C>) {
          return scope(request.context, async () => {
            await check(input, request);
            return (await definition.execute(input, request.context)) ?? null;
          });
        },
      });
    } else {
      const action = approvedAction(
        async (input: Input, request: ToolContext<C>) => {
          return scope(request.context, async () => {
            await check(input, request);
            return options.approve?.(rule, input, request.context);
          });
        },
        async (input, key, request) => {
          return scope(request.context, async () => {
            await check(input, request);
            return definition.execute(input, request.context, key);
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
    allowedTools: (context: C) => rules.filter((rule) => visible(rule, context)).map((rule) => rule.name),
  };
}
