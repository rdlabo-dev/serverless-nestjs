import { ToolKind } from '../tools/define.js';
import { createToolCatalog } from '../tools/registration.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { tool as portable } from '../tools/registry.js';
import { tool as sdkTool } from 'ai';
import type { ToolContext } from '../types/tool.js';
import { Evidence } from '../tools/evidence.js';
import { bindTools } from '../tools/binding.js';

import { prepareReads } from './reads.js';

type Shop = { shop: string; allowed: boolean };
function reply(message: string) {
  return { message };
}
const context = { shop: 'north', allowed: true };
const call = { name: 'stock', args: { shop: 'north', item: ' apple ' } };
const fields = { shop: z.string() };
const inputSchema = z.strictObject({ item: z.string().trim().min(1) });

function fixture() {
  const check = vi.fn(({ shop }: { shop: string }, current: Shop) =>
    shop === current.shop ? undefined : 'Wrong shop',
  );
  const query = vi.fn((shop: string, item: string) => shop + '/' + item);
  const stock = portable({
    kind: ToolKind.Read,
    description: 'Stock',
    enabled: (ctx: Shop) => ctx.allowed,
    inputSchema: inputSchema.extend(fields),
    async execute({ item, shop, ...rest }, { context, progress }: ToolContext<Shop>) {
      const denied = check({ shop }, context);
      if (denied) return denied;
      await progress?.('inventory');
      expect(rest).toEqual({});
      return query(context.shop, item);
    },
  });
  const bind = prepareReads({
    reply,
    tools: { stock },
  });
  return { bind, check, query };
}

it('binds per request and excludes disabled tools', async () => {
  const { bind, check, query } = fixture();
  expect(await bind({ ...context, allowed: false })).toEqual([]);
  const [north] = await bind(context);
  const [south] = await bind({ ...context, shop: 'south' });
  expect(north!.parameters).toMatchObject({
    properties: { shop: { type: 'string' }, item: { type: 'string' } },
    additionalProperties: false,
  });
  expect(await north!.validate?.(call)).toBe(true);
  expect(check).not.toHaveBeenCalled();
  const progress = vi.fn(async () => {});
  expect(await south!.execute(call, { progress })).toEqual(reply('Wrong shop'));
  expect(progress).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
  expect(await north!.execute(call, { progress })).toEqual(reply('north/apple'));
  expect(progress).toHaveBeenCalledWith('inventory');
  expect(query).toHaveBeenCalledOnce();
});

it.each([{ item: 'a' }, { shop: 'north', item: ' ' }, { shop: 'north', item: 'a', allowed: true }])(
  'rejects invalid input before scope checks %j',
  async args => {
    const { bind, check, query } = fixture();
    const [op] = await bind(context);
    expect(await op!.validate?.({ ...call, args })).toBe(false);
    expect(await op!.execute({ ...call, args }, {})).toBeUndefined();
    expect(check).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  },
);

it.each(['progress', 'validation'])('honors cancellation during %s', async phase => {
  const controller = new AbortController();
  const execute = vi.fn(() => 'unsafe');
  const stock = portable({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: inputSchema.extend({
      item: inputSchema.shape.item.refine(async () => {
        if (phase === 'validation') controller.abort();
        return true;
      }),
    }),
    async execute(_, { progress, abortSignal }) {
      await progress?.('inventory');
      abortSignal?.throwIfAborted();
      return execute();
    },
  });
  const bind = prepareReads({ tools: { stock }, reply });
  const [op] = await bind(context);
  const progress = vi.fn(async () => controller.abort());
  await expect(
    op!.execute(
      { name: 'stock', args: { item: 'apple' } },
      {
        abortSignal: controller.signal,
        progress,
      },
    ),
  ).rejects.toThrow();
  expect(progress).toHaveBeenCalledTimes(phase === 'progress' ? 1 : 0);
  expect(execute).not.toHaveBeenCalled();
});

it('preserves structured replies and retry signals', async () => {
  const stock = portable({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.object({}),
    execute: (_, { context }: ToolContext<Shop>) => (context.allowed ? reply('available') : null),
  });
  const bind = prepareReads({ tools: { stock }, reply });
  for (const allowed of [true, false]) {
    const [op] = await bind({ ...context, allowed });
    expect(await op!.execute({ name: 'stock', args: {} }, {})).toEqual(allowed ? reply('available') : undefined);
  }
});

it('keeps application messages in the authorized context', async () => {
  type Account = { messages: { allow: boolean } };
  const execute = vi.fn();
  const stock = portable({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema: z.object({}),
    async execute(_, request: ToolContext<Account>) {
      if (!request.context.messages.allow) return 'denied';
      await request.progress?.('check');
      expect(request).not.toHaveProperty('messages');
      execute(request.context.messages);
      return 'ok';
    },
  });
  const bind = prepareReads({
    tools: { stock },
    reply,
  });
  const progress = vi.fn(async () => {});
  for (const allow of [false, true]) {
    const [op] = await bind({ messages: { allow } });
    expect(await op!.execute({ name: 'stock', args: {} }, { progress })).toEqual(reply(allow ? 'ok' : 'denied'));
  }
  expect(execute).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledWith({ allow: true });
});

it('forwards the call ID and cancellation signal without provider fields', async () => {
  const signal = new AbortController().signal;
  const execute = vi.fn(async ({ item }: { item: string }) => item);
  const stock = portable({
    enabled: (ctx: Shop) => ctx.allowed,
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema,
    execute,
  });
  const [op] = await prepareReads({ tools: { stock }, reply })(context);
  expect(
    await op!.execute({ name: 'stock', id: 'call-7', args: { item: ' apple ' } }, { abortSignal: signal }),
  ).toEqual(reply('apple'));
  expect(execute).toHaveBeenCalledWith(
    { item: 'apple' },
    {
      toolCallId: 'call-7',
      abortSignal: signal,
      context,
      progress: undefined,
    },
  );
});

it('never bypasses SDK approval on a screen', () => {
  const execute = vi.fn(() => 'unsafe');
  const stock = sdkTool({ inputSchema, needsApproval: true, execute });
  expect(() =>
    prepareReads({
      // @ts-expect-error Wrapping a tool cannot bypass the portable contract.
      tools: { stock },
      reply,
    }),
  ).toThrow('portable read');
  expect(execute).not.toHaveBeenCalled();
});

it('preserves private fields and authorization getters even when service names overlap runtime options', async () => {
  class ShopService {
    #denied: boolean;
    constructor(denied: boolean) {
      this.#denied = denied;
    }
    get denied() {
      return this.#denied;
    }
    progress = 'private';
    count() {
      return this.progress;
    }
  }
  const stock = portable({
    kind: ToolKind.Read,
    description: 'Stock',
    inputSchema,
    execute(_, { context }: ToolContext<ShopService>) {
      return context.denied ? 'denied' : context.count();
    },
  });
  const bind = prepareReads({
    tools: { stock },
    reply,
  });
  for (const denied of [true, false]) {
    const service = new ShopService(denied);
    Object.freeze(service);
    const [op] = await bind(service);
    expect(await op!.execute({ name: 'stock', args: { item: 'tea' } }, {})).toEqual(
      reply(denied ? 'denied' : 'private'),
    );
  }
});

it.each([{ kind: ToolKind.Action, approve: () => false }, { approve: () => false }, { constraints: [] }])(
  'rejects uncompiled policies before exposing a tool %j',
  policy => {
    const stock = { inputSchema, execute: () => 'unsafe', ...policy };
    // @ts-expect-error Raw definitions must also be rejected through variables.
    expect(() => prepareReads({ tools: { stock }, reply })).toThrow('portable read');
  },
);

it('rejects portable actions even when passed from JavaScript', () => {
  const stock = portable({
    kind: ToolKind.Action,
    description: 'Stock',
    inputSchema,
    approval: 'not_required',
    execute: () => 'ok',
  });
  // @ts-expect-error Actions are not screen reads.
  expect(() => prepareReads({ tools: { stock }, reply })).toThrow('Screen tools must be reads');
});

it.each(['guard', 'inherited'])('rejects SDK permissions before wrapping for %s', mode => {
  const stock = { inputSchema, execute: () => 'private' };
  if (mode === 'guard') Object.defineProperty(stock, 'permissions', { value: ['secret'] });
  else Object.setPrototypeOf(stock, { permissions: ['secret'] });
  // @ts-expect-error Raw permissions are never accepted on a definition.
  expect(() => prepareReads({ tools: { stock }, reply })).toThrow('Use enabled');
});

it('uses the shared output schema before drafting, and never sends the raw result', async () => {
  const { stock } = createToolCatalog({
    stock: {
      tool: portable({
        kind: ToolKind.Read,
        enabled: (ctx: Shop) => ctx.allowed,
        description: 'Stock',
        inputSchema,
        outputSchema: z.object({ stock: z.number() }),
        execute: () => ({ stock: 12, secret: 'private' }),
      }),
    },
  });
  const bind = prepareReads({ tools: { stock }, reply });
  expect(bind({ ...context, allowed: false })).toEqual([]);
  const [read] = bind(context);
  const result = await read!.execute({ name: 'stock', args: { item: 'apple' } }, {});
  if (!(result instanceof Evidence)) throw Error('Expected public evidence');
  expect(
    await result.resolve(async (_, facts) => {
      expect(facts).toEqual({ stock: 12 });
      return '12';
    }),
  ).toEqual(reply('12'));
  expect(await bindTools({ stock })[0]!.execute({ item: 'apple' }, { context })).toEqual({ stock: 12 });
});
it('rejects ordinary SDK reads before applying a screen policy', () => {
  const execute = vi.fn(() => 'private');
  const stock = sdkTool({ inputSchema, execute });
  // @ts-expect-error SDK tools lack the portable registration.
  expect(() => prepareReads({ tools: { stock }, reply })).toThrow('portable read');
  expect(execute).not.toHaveBeenCalled();
});

it.each([12, 10000])('screens receive complete public evidence before transport pagination (%i)', async length => {
  const text = 'x'.repeat(length);
  const source = portable({
    kind: ToolKind.Read,
    description: 'Notes',
    paginate: true,
    outputSchema: z.object({ text: z.string() }),
    execute: () => ({ text, secret: 'private' }),
  });
  const { notes } = createToolCatalog({ notes: { tool: source } });
  const [screen] = prepareReads({ tools: { notes }, reply })({});
  expect(screen!.parameters).not.toHaveProperty('properties.cursor');
  const value = await screen!.execute({ name: 'notes', args: {} }, {});
  if (!(value instanceof Evidence)) throw Error('Expected evidence');
  expect(
    await value.resolve(async (_, facts) => {
      expect(facts).toEqual({ text });
      return 'ok';
    }),
  ).toEqual(reply('ok'));
  const [mcp] = bindTools({ notes });
  const page = await mcp!.execute({}, { context: {} });
  if (length > 8192) expect(page).toHaveProperty('nextCursor');
  else expect(page).toEqual({ text });
});
