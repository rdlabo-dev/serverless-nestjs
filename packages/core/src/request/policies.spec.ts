import { createToolCatalog } from '../tools/permissions.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { tool as portable } from '../tools/registry.js';
import { tool } from 'ai';
import { Evidence } from '../tools/evidence.js';
import { bindTools, guardReads } from '../tools/registry.js';
import { prepareReads, toolContext } from './policies.js';
import { draftReply, formatReply } from '../tools/rendering.js';

type Shop = { shop: string; allowed: boolean };
const reply = (message: string) => ({ message });
const context = { shop: 'north', allowed: true };
const call = { name: 'stock', args: { shop: 'north', item: ' apple ' } };
const fields = { shop: z.string() };
const inputSchema = z.strictObject({ item: z.string().trim().min(1) });

function fixture() {
  const check = vi.fn(({ shop }: { shop: string }, current: Shop) =>
    shop === current.shop ? undefined : 'Wrong shop',
  );
  const query = vi.fn((shop: string, item: string) => shop + '/' + item);
  const instructions = vi.fn((ctx: Shop) => ctx.shop);
  const stock = tool({
    inputSchema,
    execute({ item, ...rest }, sdk) {
      expect(rest).toEqual({});
      return query(toolContext<Shop>(sdk).shop, item);
    },
  });
  const bind = prepareReads({
    reply,
    tools: { stock },
    guard: { fields, check },
    policies: { stock: { enabled: (ctx) => ctx.allowed, instructions, progress: 'inventory' } },
  });
  return { bind, check, query, instructions };
}

it('binds per request and excludes disabled tools before resolving instructions', async () => {
  const { bind, check, query, instructions } = fixture();
  expect(await bind({ ...context, allowed: false })).toEqual([]);
  expect(instructions).not.toHaveBeenCalled();
  const [north] = await bind(context);
  const [south] = await bind({ ...context, shop: 'south' });
  expect(north!.instructions).toBe('north');
  expect(south!.instructions).toBe('south');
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
  async (args) => {
    const { bind, check, query } = fixture();
    const [op] = await bind(context);
    expect(await op!.validate?.({ ...call, args })).toBe(false);
    expect(await op!.execute({ ...call, args }, {})).toBeUndefined();
    expect(check).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  },
);

it('rejects shadowed scope fields and misspelled policy keys on registration', () => {
  const stock = tool({ inputSchema: z.object({ shop: z.number() }), execute: () => '' });
  expect(() => prepareReads({ tools: { stock }, reply, guard: { fields, check: () => undefined } })).toThrow(
    'Duplicate scoped input',
  );
  // @ts-expect-error A typo must not silently discard an availability rule.
  expect(() => prepareReads({ tools: { stock }, reply, policies: { stcok: { enabled: () => false } } })).toThrow(
    'Unknown tool policy',
  );
});

it.each(['scope', 'progress', 'validation'])('honors cancellation during %s', async (phase) => {
  const controller = new AbortController();
  const execute = vi.fn(() => 'unsafe');
  const stock = tool({
    inputSchema: inputSchema.extend({
      item: inputSchema.shape.item.refine(async () => {
        if (phase === 'validation') controller.abort();
        return true;
      }),
    }),
    execute,
  });
  const onToolError = vi.fn(() => reply('error'));
  const bind = prepareReads({
    tools: { stock },
    reply,
    onToolError,
    guard:
      phase === 'validation'
        ? undefined
        : {
            fields,
            check: async () => {
              if (phase === 'scope') controller.abort();
              return undefined;
            },
          },
    policies: phase === 'validation' ? undefined : { stock: { progress: 'inventory' } },
  });
  const [op] = await bind(context);
  const progress = vi.fn(async () => controller.abort());
  await expect(
    op!.execute(phase === 'validation' ? { name: 'stock', args: { item: 'apple' } } : call, {
      abortSignal: controller.signal,
      progress,
    }),
  ).rejects.toThrow();
  expect(progress).toHaveBeenCalledTimes(phase === 'progress' ? 1 : 0);
  expect(execute).not.toHaveBeenCalled();
  expect(onToolError).not.toHaveBeenCalled();
});

it('preserves structured replies and retry signals', async () => {
  const stock = tool({
    inputSchema: z.object({}),
    execute: (_, sdk) => (toolContext<Shop>(sdk).allowed ? reply('available') : null),
  });
  const bind = prepareReads({ tools: { stock }, reply });
  for (const allowed of [true, false]) {
    const [op] = await bind({ ...context, allowed });
    expect(await op!.execute(call, {})).toEqual(allowed ? reply('available') : undefined);
  }
});

it('enforces server-only checks and separates same-named SDK messages from permissions', async () => {
  type Account = { messages: { allow: boolean } };
  const execute = vi.fn();
  const stock = tool({
    inputSchema: z.object({}),
    execute: (_, sdk) => {
      execute(toolContext<Account>(sdk).messages, sdk.messages);
      return 'ok';
    },
  });
  const bind = prepareReads({
    tools: { stock },
    reply,
    guard: { fields: {}, check: (_, ctx: Account) => (ctx.messages.allow ? undefined : 'denied') },
    policies: { stock: { progress: 'check' } },
  });
  const messages = [{ role: 'user' as const, content: 'hello' }];
  const progress = vi.fn(async () => {});
  for (const allow of [false, true]) {
    const [op] = await bind({ messages: { allow } }, messages);
    expect(await op!.execute(call, { progress })).toEqual(reply(allow ? 'ok' : 'denied'));
  }
  expect(execute).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledWith({ allow: true }, messages);
});

it('rejects async availability predicates', async () => {
  const stock = tool({ inputSchema, execute: () => '' });
  // @ts-expect-error JavaScript callers can accidentally return a promise.
  const bind = prepareReads({ tools: { stock }, reply, policies: { stock: { enabled: async () => false } } });
  await expect(bind(context)).rejects.toThrow('synchronous boolean');
});

it('forwards SDK execution options', async () => {
  const messages = [{ role: 'user' as const, content: 'stock?' }];
  const signal = new AbortController().signal;
  const execute = vi.fn(async ({ item }: { item: string }) => item);
  const stock = tool({ inputSchema, execute });
  const [op] = await prepareReads({ tools: { stock }, reply })(context, messages);
  expect(
    await op!.execute({ name: 'stock', id: 'call-7', args: { item: ' apple ' } }, { abortSignal: signal }),
  ).toEqual(reply('apple'));
  expect(execute).toHaveBeenCalledWith(
    { item: 'apple' },
    expect.objectContaining({
      toolCallId: 'call-7',
      messages,
      abortSignal: signal,
      experimental_context: expect.objectContaining(context),
    }),
  );
});

it('never bypasses SDK approval when adding scope or progress', () => {
  const execute = vi.fn(() => 'unsafe');
  const stock = tool({ inputSchema, needsApproval: true, execute });
  expect(() =>
    prepareReads({
      tools: { stock },
      reply,
      guard: { fields, check: () => undefined },
      policies: { stock: { progress: 'stock' } },
    }),
  ).toThrow('approval');
  expect(execute).not.toHaveBeenCalled();
});

it('applies defaults to new tools with explicit exceptions', async () => {
  const check = vi.fn(() => 'wrong shop');
  const execute = vi.fn(() => 'ok');
  const stock = tool({ inputSchema, execute });
  const bind = prepareReads({
    reply,
    tools: { stock, price: stock, help: stock },
    guard: { fields, check },
    policies: { help: { scoped: false } },
  });
  for (const op of await bind(context)) {
    const local = op.name === 'help';
    const args = local ? { item: 'apple' } : call.args;
    expect(await op.execute({ name: op.name, args }, {})).toEqual(reply(local ? 'ok' : 'wrong shop'));
  }
  expect(check).toHaveBeenCalledTimes(2);
  expect(execute).toHaveBeenCalledOnce();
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
  const stock = tool({
    inputSchema,
    execute(_, sdk) {
      return toolContext<ShopService>(sdk).count();
    },
  });
  const bind = prepareReads({
    tools: { stock },
    reply,
    guard: { fields: {}, check: (_, ctx: ShopService) => (ctx.denied ? 'denied' : undefined) },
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

it.each([{ kind: 'action', approve: () => false }, { approve: () => false }, { constraints: [] }])(
  'rejects uncompiled policies before exposing a tool %j',
  (policy) => {
    const stock = { inputSchema, execute: () => 'unsafe', ...policy };
    // @ts-expect-error Raw definitions must also be rejected through variables.
    expect(() => prepareReads({ tools: { stock }, reply })).toThrow('SDK read tool');
  },
);

it('filters portable reads before routing and retains the screen guard and input schema', async () => {
  const execute = vi.fn(({ item }: { item: string }, options: { context: Shop }) => options.context.shop + '/' + item);
  const { stock } = createToolCatalog({
    stock: {
      permissions: ['stock', 'shop'],
      tool: portable({
        kind: 'read',
        description: 'Stock',
        inputSchema,
        execute,
      }),
    },
  });
  const bind = prepareReads({
    tools: { stock },
    reply,
    guard: {
      fields,
      check: ({ shop }, ctx: Shop) => (shop === ctx.shop ? undefined : 'Wrong shop'),
    },
  });
  expect(await bind(context)).toEqual([]);
  expect(await bind(context, [], ['stock'])).toEqual([]);
  const [op] = await bind(context, [], ['stock', 'shop']);
  expect(await op!.execute({ ...call, args: { ...call.args, shop: 'south' } }, {})).toEqual(reply('Wrong shop'));
  expect(execute).not.toHaveBeenCalled();
  const progress = vi.fn(async () => {});
  expect(await op!.execute(call, { progress })).toEqual(reply('north/apple'));
  expect(execute.mock.calls[0]?.[1]).toMatchObject({ progress });
  expect(execute).toHaveBeenCalledOnce();
});

it('rejects portable actions even when passed from JavaScript', () => {
  const stock = portable({
    kind: 'action',
    description: 'Stock',
    inputSchema,
    approve: () => true,
    execute: () => 'ok',
  });
  // @ts-expect-error Actions are not screen reads.
  expect(() => prepareReads({ tools: { stock }, reply })).toThrow('Screen tools must be reads');
});

it.each(['guard', 'progress'])('rejects SDK permissions before wrapping for %s', (mode) => {
  const stock = { inputSchema, execute: () => 'private' };
  if (mode === 'guard') Object.defineProperty(stock, 'permissions', { value: ['secret'] });
  else Object.setPrototypeOf(stock, { permissions: ['secret'] });
  const options =
    mode === 'guard' ? { guard: { fields, check: () => undefined } } : { policies: { stock: { progress: 'Reading' } } };
  expect(() => prepareReads({ tools: { stock }, reply, ...options })).toThrow('Declare permissions');
});

it('drafts only on screen and preserves the public read, guard and permissions', async () => {
  const execute = vi.fn(async () => ({ stock: 12 }));
  const { stock } = createToolCatalog({ stock: { tool: portable({ kind: 'read', description: 'Stock', inputSchema, execute }), permissions: ['stock'] } });
  const bind = prepareReads({
    tools: { stock: draftReply(stock, { instructions: 'Explain stock', includeQuestion: false }) },
    reply: (text) => ({ text }),
    guard: { fields, check: ({ shop }, ctx: Shop) => (shop === ctx.shop ? undefined : 'Denied') },
  });
  expect(await bind(context)).toEqual([]);
  const [denied] = await bind({ ...context, shop: 'south' }, [], ['stock']);
  expect(await denied!.execute(call, {})).toEqual({ text: 'Denied' });
  expect(execute).not.toHaveBeenCalled();
  const [op] = await bind(context, [], ['stock']);
  const draft = await op!.execute(call, {});
  if (!(draft instanceof Evidence)) throw new Error('Expected a draft');
  const answer = vi.fn(async () => '12 bottles');
  expect(await draft.resolve(answer)).toEqual({ text: '12 bottles' });
  expect(answer).toHaveBeenCalledWith('Explain stock', { stock: 12 }, { includeQuestion: false });
  expect(execute).toHaveBeenCalledOnce();
  const [operation] = bindTools({ stock });
  expect(await operation!.execute({ item: 'apple' }, { context, permissions: ['stock'] })).toEqual({ stock: 12 });
});

it('validates the original definition before adding shared fields', () => {
  const invalid = { kind: 'read' as const, description: 'Bad', inputSchema, execute: () => 'bad', needsApproval: true };
  // @ts-expect-error JS callers may pass unsupported approval settings.
  const stock = portable(invalid);
  expect(() => guardReads({ fields, check: () => undefined }, { stock })).toThrow();
});
it('checks grants and shared inputs before progress, formatting, drafting or a standalone read', async () => {
  const execute = vi.fn(async (args: { item: string }) => ({ stock: args.item.length }));
  const { source } = createToolCatalog({ source: { tool: portable({ kind: 'read', description: 'Stock', inputSchema, execute }), permissions: ['stock'] } });
  const { stock } = guardReads(
    { fields, check: ({ shop }, ctx: Shop) => (shop === ctx.shop ? undefined : 'Denied') },
    { stock: source },
  );
  const progress = vi.fn(async () => {});
  const format = vi.fn((value: string | { stock: number }) =>
    reply(typeof value === 'string' ? value : String(value.stock)),
  );
  const bind = prepareReads({
    tools: { stock: formatReply(stock, format) },
    reply,
    policies: { stock: { progress: 'reading' } },
  });
  const draft = prepareReads({ tools: { stock: draftReply(stock, { instructions: 'Explain' }) }, reply });
  const [standalone] = bindTools({ stock });
  expect(await bind(context, [], [])).toEqual([]);
  const other = { ...context, shop: 'south' };
  for (const prepare of [bind, draft]) {
    const [read] = await prepare(other, [], ['stock']);
    expect(await read!.execute({ ...call }, { progress })).toEqual(reply('Denied'));
  }
  expect(await standalone!.execute(call.args, { context: other, permissions: ['stock'] })).toBe('Denied');
  expect(progress).not.toHaveBeenCalled();
  expect(format).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  const [read] = await bind(context, [], ['stock']);
  expect(await read!.execute({ ...call }, { progress })).toEqual(reply('5'));
  expect(progress).toHaveBeenCalledOnce();
  expect(await standalone!.execute(call.args, { context, permissions: ['stock'] })).toEqual({ stock: 5 });
  expect(execute.mock.calls.map(([args]) => args)).toEqual([{ item: 'apple' }, { item: 'apple' }]);
});
