import { reviewedModel } from '../reviewed-model.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { z } from 'zod';
import { replay } from '../replay.mjs';

for (const maxSteps of [5, 2]) {
  test(`rejected warehouse lookups leave a reviewed limitation within ${maxSteps} steps`, async () => {
    const reviewed = [];
    const text = '現在の店頭在庫は確認できません。';
    const model = aiSdk(
      replay({
        next({ tools }) {
          return tools?.some(t => t.name === 'central') ? { name: 'central', args: { name: '月丘' } } : { text };
        },
        review(proposal) {
          reviewed.push(proposal.calls?.[0]?.name ?? 'answer');
          return proposal.calls ? 'lookup' : 'accept';
        },
      }),
    );
    const central = tool({
      kind: 'read',
      description: 'Warehouse stock only',
      inputSchema: z.strictObject({ name: z.string() }),
      execute: () => assert.fail('Rejected lookup executed'),
    });
    const result = await createAgent({ model: reviewedModel(model), tools: { central } }).run(
      '月丘の今の店頭在庫は？',
      {
        limits: { maxSteps },
      },
    );
    assert.deepEqual(reviewed, maxSteps === 5 ? ['central', 'central', 'answer'] : ['central', 'answer']);
    assert.equal(result.text, text);
  });
}

test('a missed lookup cannot consume the last chance to explain the limitation', async () => {
  const offers = [];
  const text = '現在の店頭在庫は確認できません。';
  const model = aiSdk(
    replay({
      next({ tools }) {
        offers.push(!!tools?.length);
        return { text: tools?.length ? '17本' : text };
      },
      review(proposal) {
        return proposal.answer === text ? 'accept' : 'lookup';
      },
    }),
  );
  const central = tool({
    kind: 'read',
    description: 'Warehouse stock only',
    inputSchema: z.strictObject({}),
    execute: () => assert.fail(),
  });
  const result = await createAgent({ model: reviewedModel(model), tools: { central } }).run('店頭在庫は？', {
    limits: { maxSteps: 3 },
  });
  assert.deepEqual(offers, [true, true, false]);
  assert.equal(result.text, text);
});
