// Run this same fixture against each installed checkout. Always use the
// agent's own limits, schema validation, review and classification.
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';

const id = z.string();
const wines = [
  { bottleId: 'B52', name: '月丘', price: 3480, remaining: 3 },
  { bottleId: 'B91', name: '山吹', price: 2600, remaining: 8 },
];

export const tasks = [
  ['explicit', 'ボトルID B52の価格を教えて。'],
  ['selected', '選択中の店舗で月丘の値段を調べて。', { storeId: 'S26' }],
  ['chain', '青空グループの中央店の山吹の在庫数を調べて。'],
  ['compare', '中央店の月丘と山吹の価格を比較して在庫が多い方を教えて。', { storeId: 'S26' }],
  ['ambiguous', '月丘の価格を調べて。店舗が複数ならどちらか聞いて。', { groupId: 'G73' }],
  ['keyword', '「山吹」という名前のワインの品番を検索して。'],
  ['plain', '営業時間を教えて。'],
];

export async function runTask(provider, [task, message, ephemeral]) {
  const calls = [];
  function read(name, description, input, outputSchema, execute) {
    return tool({
      kind: 'read',
      description,
      inputSchema: z.strictObject(input),
      outputSchema,
      execute(args) {
        const call = { name, args };
        calls.push(call);
        const result = execute(args);
        if (result === undefined) {
          call.rejected = true;
          throw Error('Unverified target');
        }
        return result;
      },
    });
  }
  const list = z.array(z.object({ bottleId: id, name: id }));
  const catalog = {
    detail: read(
      'detail',
      'Wine price in JPY and current stock by bottle ID.',
      { bottleId: id },
      z.object({ bottleId: id, name: id, price: z.number(), remaining: z.number() }),
      ({ bottleId }) => wines.find(w => w.bottleId === bottleId),
    ),
    bottles: read(
      'bottles',
      'List wines in a store, optionally by keyword.',
      { storeId: id, keyword: id.optional() },
      list,
      ({ storeId, keyword }) =>
        storeId === 'S26' && task !== 'ambiguous'
          ? wines.filter(w => !keyword || w.name.includes(keyword)).map(({ bottleId, name }) => ({ bottleId, name }))
          : undefined,
    ),
    stores: read(
      'stores',
      'List stores in a group.',
      { groupId: id },
      z.array(z.object({ storeId: id, name: id })),
      ({ groupId }) =>
        groupId === 'G73'
          ? [{ storeId: 'S26', name: '中央店' }, ...(task === 'ambiguous' ? [{ storeId: 'S34', name: '西店' }] : [])]
          : undefined,
    ),
    groups: read('groups', 'List groups.', {}, z.array(z.object({ groupId: id, name: id })), () => [
      { groupId: 'G73', name: '青空' },
    ]),
    search: read(
      'search',
      'Search the wine catalogue by wine name for its product code.',
      { name: id },
      z.object({ code: id }),
      ({ name }) => (name === '山吹' ? { code: 'W-136' } : undefined),
    ),
  };
  const tools =
    task === 'plain'
      ? {
          hours: read('hours', 'Opening hours.', {}, z.object({ opens: id, closes: id }), () => ({
            opens: '11:00',
            closes: '19:00',
          })),
        }
      : catalog;
  const agent = createAgent({ model: aiSdk(provider), tools });
  const start = performance.now();
  const result = await agent.run(message, { ephemeral });
  return {
    task,
    calls,
    text: result.text,
    ms: Math.round(performance.now() - start),
    stages: result.usage.calls.map(c => c.stage),
  };
}

if (import.meta.main) {
  const [, , flag, path] = process.argv;
  if (flag !== '--live' || !path) throw Error('Expected --live <metered adapter path>');
  const adapter = await import(pathToFileURL(path).href);
  for (const task of tasks) {
    const session = await adapter.connect({ suite: 'wine', id: task[0], channel: 'sdk' });
    try {
      const result = await runTask(session.connection.provider.models.routine, task);
      console.log(JSON.stringify({ ...result, usage: await session.settle() }));
    } finally {
      await session.close();
    }
  }
}
