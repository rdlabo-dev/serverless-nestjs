import { ToolKind } from './define.js';
import { createToolCatalog } from './registration.js';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { formatToolError } from './catalog.js';
import { bindTools } from './binding.js';
import { guardReads, tool, type PortableRead } from './registry.js';
import { prepareReads } from '../request/policies.js';
import { draftReply, formatReply } from './rendering.js';

import { Evidence } from './evidence.js';
type Context = { shop: string; allowed: boolean };
function reply(message: string) {
  return { message };
}
type Reply = ReturnType<typeof reply>;
const context = { shop: 'east', allowed: true };
const inputSchema = z.strictObject({});
const base = { kind: ToolKind.Read as const, description: 'stock', inputSchema };
const stock = tool({ ...base, execute: () => ({ count: 12 }) });
const privateRead = tool({ ...base, execute: () => 'ok' });
function format({ count }: { count: number }) {
  return reply(String(count));
}
const guard = {
  fields: { shop: z.string() },
  check: ({ shop }: { shop: string }, ctx: Context) => (ctx.shop === shop ? undefined : 'Denied'),
};
it('shares only explicit reads, including checks and excluding chat formatting', async () => {
  const shared = guardReads(guard, { stock });
  const chat = {
    tools: {
      local: privateRead,
      stock: formatReply(shared.stock, value => (typeof value === 'string' ? reply(value) : format(value))),
    },
    policies: { local: { enabled: (ctx: Context) => ctx.allowed } },
  };
  expectTypeOf(shared).not.toHaveProperty('local');
  const [operation] = bindTools(shared);
  expect(Object.keys(shared)).toEqual(['stock']);
  expect(await operation!.execute({ shop: 'east' }, { context })).toEqual({ count: 12 });
  expect(await operation!.execute({ shop: 'west' }, { context })).toBe('Denied');
  const reads = await prepareReads({ ...chat, reply })({ ...context, allowed: false });
  expect(reads.map(r => r.name)).toEqual(['stock']);
  expect(await reads[0]!.execute({ name: 'stock', args: { shop: 'east' } }, {})).toEqual(reply('12'));
});

it('preserves permission declarations and scopes error handling to one group', async () => {
  function fail(): never {
    throw Error('unavailable');
  }
  const { operation } = createToolCatalog({
    operation: { tool: tool({ ...base, enabled: (ctx: Context) => ctx.allowed, execute: fail }) },
  });
  const onError = vi.fn(() => reply('Try again'));
  const shared = guardReads(guard, { first: operation });
  const chat = {
    tools: { ...shared, second: operation },
    onToolError: formatToolError<Context, Reply>({ first: onError }),
  };
  const [op] = bindTools(shared);
  expect(op!.enabled({ ...context, allowed: false })).toBe(false);
  expect(op!.enabled(context)).toBe(true);
  const bind = prepareReads({ ...chat, reply });
  expect(await bind({ ...context, allowed: false })).toEqual([]);
  const [first, second] = await bind(context);
  expect(await first!.execute({ name: 'first', args: { shop: 'east' } }, {})).toEqual(reply('Try again'));
  await expect(second!.execute({ name: 'second', args: {} }, {})).rejects.toThrow('unavailable');
  expect(onError).toHaveBeenCalledOnce();
});
it('keeps screen-only settings out of shared permissions', () => {
  const entry = { tool: privateRead, enabled: () => false } as const;
  expect(() => createToolCatalog({ bad: entry })).toThrow(/Expected tool/);
  expect(() =>
    // @ts-expect-error A screen formatter cannot authorize a shared read.
    createToolCatalog({ bad: { tool: formatReply(privateRead, reply) } }),
  ).toThrow();
});

it('infers guard inputs from each schema and requires sufficient context', () => {
  const reads = { stock: privateRead };
  const byShop = guardReads(
    {
      fields: guard.fields,
      check: ({ shop }, ctx: Pick<Context, 'shop'>) => (shop.trim() === ctx.shop ? undefined : 'Denied'),
    },
    reads,
  );
  const byAccess = guardReads(
    {
      fields: { qty: z.number() },
      check: ({ qty }, ctx: Pick<Context, 'allowed'>) => (ctx.allowed ? undefined : qty.toFixed()),
    },
    reads,
  );
  void bindTools(byShop)[0]!.execute({ shop: 'east' }, { context: { shop: 'east' } });
  const mixed = context.allowed ? byShop : byAccess;
  const conditional = context.allowed ? byShop : reads;
  function _checkContext() {
    guardReads(
      {
        fields: { shop: z.number() },
        // @ts-expect-error The schema supplies numbers.
        check: ({ shop }: { shop: string }) => shop.trim(),
      },
      reads,
    );
    const admin = guardReads(
      {
        fields: {},
        check: (_, ctx: Context & { admin: boolean }) => (ctx.admin ? undefined : 'Denied'),
      },
      reads,
    );
    // @ts-expect-error The screen cannot supply an admin context.
    prepareReads({ tools: admin, reply })(context);
    // @ts-expect-error Both possible guards must be supported.
    bindTools(mixed)[0]!.execute({ shop: 'east' }, { context: { shop: 'east' } });
    // @ts-expect-error Conditional guards still need context.
    bindTools(conditional)[0]!.execute({ shop: 'east' }, { context: {} });
  }
  expect(Object.keys(mixed)).toEqual(['stock']);
});

it('keeps rejected reads private and preserves the fallback if its reporter fails', async () => {
  const denied = new Error('denied');
  const bad = tool({
    ...base,
    execute() {
      throw denied;
    },
  });
  const report = vi.fn(async () => {
    throw new Error('offline');
  });
  const failure = { when: (e: unknown) => e === denied, report, message: (ctx: Context) => ctx.shop };
  const onToolError = formatToolError<Context, Reply>({ a: failure, b: { ...failure, when: () => false } });
  const [a, b] = await prepareReads({ tools: { a: bad, b: bad }, onToolError, reply })(context);
  expect(await a!.execute({ name: 'a', args: {} }, {})).toEqual(reply('east'));
  await expect(b!.execute({ name: 'b', args: {} }, {})).rejects.toBe(denied);
  expect(report).toHaveBeenCalledOnce();
  formatToolError<Context, Reply>({
    // @ts-expect-error The handler cannot require additional context.
    bad: { ...failure, message: (ctx: Context & { admin: string }) => ctx.admin },
  });
  // @ts-expect-error A tool may throw any value.
  formatToolError<Context, Reply>({ bad: { ...failure, when: (e: TypeError) => !!e.message } });
});

it('keeps guarded drafting private to chat while sharing the permissioned source', async () => {
  const { source } = createToolCatalog({
    source: { tool: tool({ ...base, enabled: (ctx: Context) => ctx.allowed, execute: () => ({ count: 12 }) }) },
  });
  const shared = guardReads(guard, { stock: source });
  const chat = {
    tools: { stock: draftReply(shared.stock, { instructions: 'Explain', includeQuestion: false }) },
  };
  expectTypeOf(shared.stock).toMatchTypeOf<PortableRead<Context, { count: number } | string>>();
  const explicit = draftReply<Context>(stock, { instructions: 'Explain' });
  expect(explicit.source).toBe(stock);
  const [op] = bindTools(shared);
  const access = { context };
  expect(op!.enabled({ ...context, allowed: false })).toBe(false);
  expect(await op!.execute({ shop: 'east' }, access)).toEqual({ count: 12 });
  expect(await op!.execute({ shop: 'west' }, access)).toBe('Denied');
  const bind = prepareReads({ ...chat, reply });
  expect(await bind({ ...context, allowed: false })).toEqual([]);
  const [read] = await bind(context);
  const run = (shop: string) => read!.execute({ name: 'stock', args: { shop } }, {});
  expect(await run('west')).toEqual(reply('Denied'));
  const evidence = await run('east');
  if (!(evidence instanceof Evidence)) throw Error('Expected a draft');
  const answer = vi.fn(async () => '12');
  expect(await evidence.resolve(answer)).toEqual(reply('12'));
  expect(answer).toHaveBeenCalledWith('Explain', { count: 12 }, { includeQuestion: false });
});

it('types stream consumers against the last yield and validates it before formatting', async () => {
  async function* execute(): AsyncGenerator<number> {
    yield 1;
    yield 12;
  }
  const read = tool({ ...base, execute });
  formatReply(read, value => {
    expectTypeOf(value).toEqualTypeOf<number | undefined>();
    return reply(value?.toFixed() ?? 'empty');
  });
  // @ts-expect-error The schema must accept the yielded value.
  tool({ ...base, execute, outputSchema: z.string() });
  const checked = tool({
    ...base,
    execute: async () => execute(),
    outputSchema: z.number().transform(String),
  });
  formatReply(checked, value => {
    expectTypeOf(value).toEqualTypeOf<string>();
    return reply(value);
  });
  const [operation] = bindTools({ checked });
  expect(await operation!.execute({}, { context })).toBe('12');
  tool({
    ...base,
    kind: ToolKind.Action,
    approval: 'not_required',
    execute,
    reply(value) {
      expectTypeOf(value).toEqualTypeOf<number | undefined>();
      return String(value);
    },
    toModelOutput(value) {
      expectTypeOf(value).toEqualTypeOf<number | undefined>();
      return { count: value ?? 0 };
    },
  });
});

it('accepts only an empty argument object when a schema is omitted', async () => {
  const execute = vi.fn(() => ['group']);
  const groups = tool({ kind: ToolKind.Read, description: 'List groups', execute });
  const [read] = bindTools({ groups });
  expect(read!.parameters).toMatchObject({ type: 'object', properties: {}, additionalProperties: false });
  await expect(read!.execute({ groupId: 'other' }, { context })).resolves.toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
  expect(await read!.execute({}, { context })).toEqual(['group']);
});
