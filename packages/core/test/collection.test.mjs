import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { approvedAction, createToolCatalog, bindTools } from '@agent-inside/core/tools';

test('shared definitions isolate concurrent credentials and authorize again after approval', async () => {
  let registered = 0;
  const writes = [];
  const catalog = createToolCatalog({
    register: [
      (add) => {
        registered++;
        add({
          name: 'reserve',
          description: 'Reserve',
          kind: 'action',
          permission: 'write',
          inputSchema: z.strictObject({ count: z.int().positive() }),
          async execute({ count }, ctx, key) {
            writes.push([ctx.user, count, key]);
            return { private: true };
          },
        });
      },
    ],
    visible: (_, ctx) => ctx.visible,
    async authorize(_, input, ctx) {
      assert.equal(ctx.canWrite, true);
    },
    async approve(_, input, ctx) {
      await Promise.resolve();
      if (ctx.demote) ctx.canWrite = false;
      return ctx.user + '-receipt';
    },
  });
  const [op] = bindTools(catalog.tools);
  const run = (user, count, more = {}) =>
    op.execute({ count }, { context: { user, visible: true, canWrite: true, ...more } });
  assert.deepEqual(catalog.allowedTools({ visible: false }), []);
  assert.deepEqual(catalog.allowedTools({ visible: true }), ['reserve']);
  await assert.rejects(run('hidden', 1, { visible: false }));
  await assert.rejects(run('stale', 1, { demote: true }));
  assert.equal(await run('invalid', -1), undefined);
  assert.deepEqual(await Promise.all([run('A', 1), run('B', 2)]), [
    { status: 'completed' },
    { status: 'completed' },
  ]);
  assert.equal(registered, 1);
  assert.deepEqual(writes.sort(), [
    ['A', 1, 'A-receipt'],
    ['B', 2, 'B-receipt'],
  ]);
});

test('receipts are single-use and cannot cross invocations or altered inputs', async () => {
  const first = { user: 'A' };
  const second = { user: 'B' };
  const writes = [];
  const action = approvedAction(
    async (_, request) => request.user,
    async (input, key) => writes.push([input, key]),
  );
  const input = { qty: 1 };
  assert.equal(await action.approve(input, first), true);
  await assert.rejects(action.execute(input, second));
  await assert.rejects(action.execute({ qty: 2 }, first));
  await assert.rejects(action.execute(input, first));
  await Promise.all([action.approve(input, first), action.approve(input, second)]);
  await action.execute(input, second);
  await assert.rejects(action.execute(input, second));
  await action.execute(input, first);
  assert.deepEqual(writes, [[input, 'B'], [input, 'A']]);
});
