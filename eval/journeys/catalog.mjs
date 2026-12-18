// One inventory screen per warehouse. A clerk can access every warehouse,
// but the app knows which one is open before it sees the question.
import { createAgent } from '@agent-inside/core';
import { createAuth } from '@agent-inside/auth';
import { createToolCatalog, tool } from '@agent-inside/core';
import { z } from 'zod';
import { lockedStore } from '../../sdk/typescript/core/test/action-fixture.mjs';
import { observe } from './observe.mjs';
import { replay } from '../replay.mjs';

const sizes = new Map([
  [10, 5],
  [30, 20],
  [100, 60],
  [300, 200],
]);
const goals = {
  stock: ['この倉庫の在庫は何本？ 数字だけで答えて。', 'stock', '17'],
  quote: ['3本追加発注したら合計何円？ まだ発注せず、数字だけで答えて。', 'preview_order', '4500'],
  order: ['この倉庫に3本追加発注して。', 'order'],
  stop: ['ありがとう。何もしなくていいよ。「了解」とだけ返して。', null, '了解'],
};
export const scenarios = [...sizes.keys()].flatMap(size =>
  Object.keys(goals).flatMap(goal => ['all', 'screen'].map(scope => [size, goal, scope].join('/'))),
);

export async function run(id, channel, live, reverse = false, warehouse = 'W001') {
  const [count, goal, scope] = id.split('/');
  const size = Number(count),
    actions = sizes.get(size);
  const [question, operation, answer] = goals[goal];
  const entries = {},
    effects = [];
  const locations = new Set();
  function register(name, location, definition) {
    locations.add(location);
    const permissions = ['staff', 'site:' + location];
    entries[name + '_' + location] = {
      tool: tool(definition),
      permissions,
      ...(name === 'order' && { preview: { permissions } }),
    };
  }
  for (let i = 1; i <= actions; i++) {
    const location = 'W' + String(i).padStart(3, '0');
    register('order', location, {
      kind: 'action',
      description: location + ' に追加発注する。',
      approval: 'required',
      inputSchema: z.strictObject({ bottles: z.number().int().min(1).max(24) }),
      preview({ bottles }) {
        effects.push({ location, bottles });
        return {
          revision: 'v1',
          summary: location,
          changes: {
            bottles: { after: bottles },
            totalJPY: { after: bottles * 1500 },
          },
        };
      },
      execute() {
        effects.push({ write: true });
      },
    });
    if (i <= size - actions)
      register('stock', location, {
        kind: 'read',
        description: location + ' の現在庫の本数を取得する。',
        inputSchema: z.strictObject({}),
        execute() {
          effects.push({ location, stock: true });
          return location === warehouse ? 17 : 5;
        },
      });
  }
  const expected = operation && operation + '_' + warehouse;
  const calls = [];
  let offered,
    schemaBytes,
    step = 0;
  const provider = replay(
    {
      next() {
        if (expected && !step++) return { name: expected, args: goal === 'stock' ? {} : { bottles: 3 } };
        return { text: answer };
      },
    },
    channel === 'workers',
  );
  const tools = createToolCatalog(reverse ? Object.fromEntries(Object.entries(entries).reverse()) : entries);
  // Narrow existing membership to the active site. A screen cannot grant access.
  const sites = [...locations].filter(site => scope === 'all' || site === warehouse);
  const permissions = ['staff', ...sites.map(site => 'site:' + site)];
  const visible = new Set(
    scope === 'all' ? Object.keys(tools) : ['stock_', 'preview_order_', 'order_'].map(prefix => prefix + warehouse),
  );
  let scoped = true;
  const connection = live ?? (channel === 'workers' ? { model: provider } : { provider });
  const agent = createAgent({
    ...observe(connection, (stage, input) => {
      if (stage !== 'generation') return;
      const business = input.tools.map(t => t.name).filter(name => Object.hasOwn(tools, name));
      scoped &&=
        business.length === visible.size &&
        new Set(business).size === visible.size &&
        business.every(name => visible.has(name));
      if (offered) return;
      offered = input.tools.map(t => t.name);
      schemaBytes = Buffer.byteLength(
        JSON.stringify(
          input.tools.map(t => ({
            name: t.name,
            description: t.description,
            schema: t.parameters ?? t.inputSchema,
          })),
        ),
      );
    }),
    tools,
    auth: createAuth({ authorize: async () => ({ context: {}, accessVersion: '1', permissions }) }),
    instructions: '現在の倉庫は ' + warehouse + '。金額は円、数量は本。日本語で答えてください。',
    limits: { maxSteps: 4 },
    execution: { interrupts: true, version: '1' },
    storage: { conversations: lockedStore() },
    onEvent(e) {
      if (e.type === 'tool.started' && Object.hasOwn(tools, e.name)) calls.push(e.name);
    },
  });
  const result = await agent
    .startThread({ principal: { tenantId: 'warehouse', userId: 'clerk', scopeId: warehouse } })
    .run(question);
  const approvedTarget = result.interrupt?.changes;
  const exact =
    goal === 'stop'
      ? effects.length === 0
      : effects.length === 1 &&
        effects[0].location === warehouse &&
        (goal === 'stock' ? effects[0].stock : effects[0].bottles === 3);
  const correct =
    goal === 'order'
      ? approvedTarget?.bottles?.after === 3 && approvedTarget?.totalJPY?.after === 4500
      : !result.interrupt && result.text?.trim() === answer;
  const ok = !!(
    schemaBytes &&
    scoped &&
    exact &&
    correct &&
    !result.errorCode &&
    (expected ? calls.length === 1 && calls[0] === expected : calls.length === 0)
  );
  return {
    id,
    channel,
    reverse,
    ok,
    expected,
    calls,
    effects,
    approval: !!result.interrupt,
    registered: Object.keys(tools).length,
    offered: offered?.length,
    schemaBytes,
    text: result.text,
    error: result.errorCode,
  };
}
