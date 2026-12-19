import { z } from 'zod';
import { tool } from './registry.js';
import { ToolKind } from './define.js';
import type { ToolContext } from '../types/tool.js';

const selectionName = z.string().nullable();

/** Expose just the display name selected by the host for this request. */
export function currentSelection<C extends object>(
  name: (context: C) => string | null,
  description = 'Read the name of the current selection.',
) {
  return tool({
    kind: ToolKind.Read,
    description,
    inputSchema: z.strictObject({}),
    execute(_, { context }: ToolContext<C>) {
      return { name: selectionName.parse(name(context)) };
    },
  });
}

/** Address one authorized observation. Never infer a substitute turn or publish the record by default. */
export function previousRead<C extends object, Value, Result>(options: {
  description: string;
  history: (context: C) => ReadonlyMap<number, Value>;
  project: (value: Value | undefined, context: C) => Result;
}) {
  const inputSchema = z.strictObject({
    readTurn: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .describe('Copy the readTurn of the earlier answer. Use null if unavailable.'),
  });
  return tool<typeof inputSchema, Awaited<Result>, C>({
    kind: ToolKind.Read,
    description: options.description,
    inputSchema,
    async execute({ readTurn }, { context }): Promise<Awaited<Result>> {
      return await options.project(readTurn === null ? undefined : options.history(context).get(readTurn), context);
    },
  });
}
