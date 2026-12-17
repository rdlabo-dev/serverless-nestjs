import { createAgentHandler } from '../dist/request/register.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { actionSdk, lockedStore } from './action-fixture.mjs';

const inputSchema = z.strictObject({ date: z.iso.date() });
const tools = {
  stock: tool({ kind: ToolKind.Read, description: 'Read stock', inputSchema, execute: ({ date }) => date }),
};
const [stock] = bindTools(tools);
test('ordinary ISO dates resolve per request without changing the app schema', async () => {
  assert.match(JSON.stringify(stock.parameters), /tomorrow/);
  assert.equal(inputSchema.safeParse({ date: 'today' }).success, false);
  await Promise.all(
    [
      ['2026-12-07', 18, '2026-12-18'],
      ['2026-12-18', 18, '2026-12-18'],
      ['2026-12-31', 1, '2027-01-01'],
      ['2026-04-01', 31, '2026-05-31'],
      ['2028-02-01', 29, '2028-02-29'],
      ['2026-12-07', 32, undefined],
      ['2026-12-31', 'tomorrow', '2027-01-01'],
      ['2028-03-01', 'yesterday', '2028-02-29'],
      ['2026-12-31', { period: 'next_month', edge: 'to' }, '2027-01-31'],
      ['2026-12-31', { period: 'this_week', edge: 'from' }, '2026-12-28'],
    ].map(async ([today, day, expected]) => {
      const date = typeof day === 'number' ? { dayOfMonth: day, direction: 'next' } : day;
      assert.equal(await stock.execute({ date }, { context: {}, calendar: { today } }), expected);
    }),
  );
});

test('nested dates preserve strictness and refinements. Literal fields stay literal', async () => {
  const [read] = bindTools({
    read: tool({
      kind: ToolKind.Read,
      description: 'read',
      inputSchema: z.strictObject({
        dates: z.array(z.iso.date().refine((date) => date !== '2026-12-01')).nullable(),
        birthday: z.iso.date().meta({ relative: false }),
      }),
      execute: (args) => args,
    }),
  });
  const query = (args) =>
    read.execute(
      { birthday: '1990-01-01', dates: ['tomorrow'], ...args },
      { context: {}, calendar: { today: '2026-12-01' } },
    );
  assert.deepEqual((await query({})).dates, ['2026-12-02']);
  for (const args of [{ extra: 1 }, { dates: ['today'] }, { birthday: 'today' }])
    assert.equal(await query(args), undefined);
});

test('portable reads use the same calendar with screen guards', async () => {
  const agent = createAgentHandler({
    provider: { models: { routine: 'a', reasoning: 'b', advanced: 'c' } },
    tools,
    schema: z.object({}),
    reply: (message) => ({ message }),
    guard: { fields: { shop: z.string() }, check: ({ shop }) => (shop === 'north' ? undefined : 'denied') },
    prepare: async () => ({ message: 'stock', context: {}, calendar: { today: '2028-02-28' } }),
  });
  const plan = await agent.plan({});
  const read = plan.tools.find((t) => t.name === 'stock');
  for (const [shop, message] of [
    ['north', '2028-02-29'],
    ['west', 'denied'],
  ]) {
    const call = { name: 'stock', args: { shop, date: 'tomorrow' } };
    assert.ok(await read.validate(call));
    assert.deepEqual(await read.execute(call, {}), { message });
  }
});

test('an approved date cannot drift across midnight', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T15:05Z') });
  const seen = [];
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema,
    approval: 'required', preview: ({ date }) => ({ summary: date, revision: 'v1', changes: {} }),
    execute: ({ date }) => {
      seen.push(date);
      return { ok: true };
    },
  });
  const agent = createAgent({
    model: aiSdk(actionSdk([], { date: 'tomorrow' })),
    tools: { reserve },
    timeZone: 'Asia/Tokyo',
    execution: { interrupts: true, version: 'v1', ttlMs: 172800000 },
    storage: { conversations: lockedStore() },
  });
  const thread = agent.startThread({ scope: ['user'] });
  const first = await thread.run('reserve tomorrow');
  assert.equal(first.interrupt?.summary, '2027-01-02');
  t.mock.timers.tick(86400000);
  await thread.resume({ interruptId: first.interrupt.interruptId, approved: true });
  assert.deepEqual(seen, ['2027-01-02']);
});
