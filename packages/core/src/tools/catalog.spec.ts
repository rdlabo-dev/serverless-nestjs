import { expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { defineReads } from './catalog.js';
import { bindTools, tool, definePermissions, type PortableRead } from './registry.js';
import { prepareReads } from '../request/policies.js';
import { draftReply, formatReply } from './rendering.js';

import { Evidence } from './evidence.js';
type Context = { shop: string; allowed: boolean };
const reply = (message: string) => ({ message });
const register = defineReads<Context, ReturnType<typeof reply>>();
const context = { shop: 'east', allowed: true };
const inputSchema = z.strictObject({});
const base = { kind: 'read' as const, description: 'stock', inputSchema };
const stock = tool({ ...base, execute: () => ({ count: 12 }) });
const privateRead = tool({ ...base, execute: () => 'ok' });
const format = ({ count }: { count: number }) => reply(String(count));
const guard = {
  fields: { shop: z.string() },
  check: ({ shop }: { shop: string }, ctx: Context) => (ctx.shop === shop ? undefined : 'Denied'),
};
it('shares only explicit reads, including checks and excluding chat formatting', async () => {
  const { chat, shared } = register({
    local: { tool: privateRead, enabled: (ctx) => ctx.allowed },
    stock: { tool: formatReply(stock, format), guard, shared: true },
  });
  // @ts-expect-error Chat-only entries are absent from the external catalog.
  shared.local;
  const [operation] = bindTools(shared);
  expect(Object.keys(shared)).toEqual(['stock']);
  expect(await operation!.execute({ shop: 'east' }, { context })).toEqual({ count: 12 });
  expect(await operation!.execute({ shop: 'west' }, { context })).toBe('Denied');
  const reads = await prepareReads({ ...chat, reply })({ ...context, allowed: false });
  expect(reads.map((r) => r.name)).toEqual(['stock']);
  expect(await reads[0]!.execute({ name: 'stock', args: { shop: 'east' } }, {})).toEqual(reply('12'));
});

it('preserves permission declarations and scopes error handling to one group', async () => {
  const permissions = definePermissions({ read: 'read' });
  const fail = () => {
    throw Error('unavailable');
  };
  const operation = permissions.tool({ ...base, permissions: ['read'], execute: fail });
  const onError = vi.fn(() => reply('Try again'));
  const { chat, shared } = register({
    first: { tool: operation, shared: true, guard, onError },
    second: { tool: operation },
  });
  const [op] = bindTools(shared);
  expect(op!.permits([])).toBe(false);
  expect(op!.permits(['read'])).toBe(true);
  const bind = prepareReads({ ...chat, reply });
  expect(await bind(context, [], [])).toEqual([]);
  const [first, second] = await bind(context, [], ['read']);
  expect(await first!.execute({ name: 'first', args: { shop: 'east' } }, {})).toEqual(reply('Try again'));
  await expect(second!.execute({ name: 'second', args: {} }, {})).rejects.toThrow('unavailable');
  expect(onError).toHaveBeenCalledOnce();
});
it('rejects ambiguous sharing and misplaced permissions', () => {
  // @ts-expect-error Chat visibility is not authorization for shared tools.
  expect(() => register({ bad: { tool: privateRead, shared: true, enabled: () => false } })).toThrow();
  // @ts-expect-error Permissions live on portable definitions.
  expect(() => register({ bad: { tool: privateRead, permissions: ['read'] } })).toThrow();
});

it('infers guard inputs from each schema and requires sufficient context', () => {
  register({
    a: {
      tool: privateRead,
      guard: {
        fields: { shop: z.string() },
        check: ({ shop }, ctx) => (shop.trim() === ctx.shop ? undefined : 'Denied'),
      },
    },
    b: { tool: privateRead, guard: { fields: { qty: z.number() }, check: ({ qty }) => qty.toFixed() } },
  });
  register({
    bad: {
      tool: privateRead,
      // @ts-expect-error The schema supplies numbers.
      guard: { fields: { shop: z.number() }, check: ({ shop }: { shop: string }) => shop.trim() },
    },
  });
  register({
    bad: {
      tool: privateRead,
      // @ts-expect-error Chat cannot supply admin.
      guard: { fields: {}, check: (_, ctx: Context & { admin: boolean }) => (ctx.admin ? undefined : 'Denied') },
    },
  });
  const { shared } = register({ stock: { tool: privateRead, shared: true, ...(context.allowed ? { guard } : {}) } });
  const minimal = register({
    stock: {
      tool: privateRead,
      shared: true,
      guard: {
        fields: guard.fields,
        check: ({ shop }, ctx: Pick<Context, 'shop'>) => (ctx.shop === shop ? undefined : 'Denied'),
      },
    },
  });
  void bindTools(minimal.shared)[0]!.execute({ shop: 'east' }, { context: { shop: 'east' } });
  const guarded = { tool: privateRead, shared: true, guard, progress: 'checking' } as const;
  const plain = { tool: privateRead, shared: true, progress: 'loading' } as const;
  const conditional = register({ stock: context.allowed ? guarded : plain });
  const byShop = {
    ...guarded,
    guard: { fields: guard.fields, check: (_: unknown, ctx: Pick<Context, 'shop'>) => ctx.shop.trim() },
  };
  const byAccess = {
    ...guarded,
    guard: {
      fields: guard.fields,
      check: (_: unknown, ctx: Pick<Context, 'allowed'>) => (ctx.allowed ? undefined : 'Denied'),
    },
  };
  const mixed = register({ stock: context.allowed ? byShop : byAccess });
  function checkContext() {
    // @ts-expect-error Both possible guards must be supported.
    bindTools(mixed.shared)[0]!.execute({ shop: 'east' }, { context: { shop: 'east' } });
    // @ts-expect-error A union of entries must also retain the guard context.
    bindTools(conditional.shared)[0]!.execute({ shop: 'east' }, { context: {} });
    // @ts-expect-error Conditional guards still need context.
    bindTools(shared)[0]!.execute({ shop: 'east' }, { context: {} });
  }
  expect(Object.keys(shared)).toEqual(['stock']);
});

it('keeps rejected reads private and preserves the fallback if its reporter fails', async () => {
  const denied = new Error('denied');
  const bad = tool({
    ...base,
    execute: () => {
      throw denied;
    },
  });
  const report = vi.fn(async () => {
    throw new Error('offline');
  });
  const failure = { when: (e: unknown) => e === denied, report, message: (ctx: Context) => ctx.shop };
  const { chat } = register({
    a: { tool: bad, onError: failure },
    b: { tool: bad, onError: { ...failure, when: () => false } },
  });
  const [a, b] = await prepareReads({ ...chat, reply })(context);
  expect(await a!.execute({ name: 'a', args: {} }, {})).toEqual(reply('east'));
  await expect(b!.execute({ name: 'b', args: {} }, {})).rejects.toBe(denied);
  expect(report).toHaveBeenCalledOnce();
  // @ts-expect-error The handler cannot require additional context.
  register({ bad: { tool: bad, onError: { ...failure, message: (ctx: Context & { admin: string }) => ctx.admin } } });
  // @ts-expect-error A tool may throw any value.
  register({ bad: { tool: bad, onError: { ...failure, when: (e: TypeError) => !!e.message } } });
});

it('keeps guarded drafting private to chat while sharing the permissioned source', async () => {
  const permissions = definePermissions({ read: 'read' });
  const source = permissions.tool({ ...base, permissions: ['read'], execute: () => ({ count: 12 }) });
  const { chat, shared } = register({
    stock: { tool: draftReply(source, { instructions: 'Explain', includeQuestion: false }), guard, shared: true },
  });
  expectTypeOf(shared.stock).toMatchTypeOf<PortableRead<Context, { count: number } | string, true>>();
  const explicit = draftReply<Context>(stock, { instructions: 'Explain' });
  expect(explicit.source).toBe(stock);
  const [op] = bindTools(shared);
  const access = { context, permissions: ['read'] };
  expect(op!.permits([])).toBe(false);
  expect(await op!.execute({ shop: 'east' }, access)).toEqual({ count: 12 });
  expect(await op!.execute({ shop: 'west' }, access)).toBe('Denied');
  const bind = prepareReads({ ...chat, reply });
  expect(await bind(context)).toEqual([]);
  const [read] = await bind(context, [], access.permissions);
  const run = (shop: string) => read!.execute({ name: 'stock', args: { shop } }, {});
  expect(await run('west')).toEqual(reply('Denied'));
  const evidence = await run('east');
  if (!(evidence instanceof Evidence)) throw Error('Expected a draft');
  const answer = vi.fn(async () => '12');
  expect(await evidence.resolve(answer)).toEqual(reply('12'));
  expect(answer).toHaveBeenCalledWith('Explain', { count: 12 }, { includeQuestion: false });
});
