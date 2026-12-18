import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { vercelGateway } from '@agent-inside/core/vercel';
import { tools } from '../../../../examples/typescript/support/inventory.mjs';

test('one Gateway key covers Jev, SDK tool calls, follow-up generation and reviews', async t => {
  const requests = [];
  let generated = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const req = new Request(input, init);
    const body = await req.json();
    requests.push({ req, body });
    if (req.url.endsWith('/decisions')) {
      const answers = body.questions.map(({ name }) => ({
        type: 'choice',
        name,
        choice: { difficulty: 'reasoning', review: 'accept', read: 'stock' }[name],
        confidence: 1,
      }));
      return Response.json({
        answers: answers.reverse(),
        usage,
        provider_metadata: { gateway: { cost: '0.001' } },
      });
    }
    const lookup = !generated++;
    return Response.json({
      content: lookup
        ? [{ type: 'tool-call', toolCallId: 'c1', toolName: 'stock', input: '{"sku":"red"}' }]
        : [{ type: 'text', text: '12 bottles' }],
      finishReason: { unified: lookup ? 'tool-calls' : 'stop' },
      usage: { inputTokens: { total: 4 }, outputTokens: { total: 2 } },
      providerMetadata: { gateway: { cost: '0.002' } },
      warnings: [],
    });
  });
  const agent = createAgent({
    model: aiSdk(vercelGateway('test-key'), { reasoning: 'openai/gpt-4.1-nano' }),
    tools,
  });
  const result = await agent.startThread().run('red stock?');
  assert.equal(result.text, '12 bottles');
  assert.equal(requests.length, 5);
  for (const { req, body } of requests) {
    assert.equal(req.headers.get('authorization'), 'Bearer test-key');
    assert.equal(new URL(req.url).origin, 'https://ai-gateway.vercel.sh');
    if (body.questions) {
      assert.equal(new URL(req.url).pathname, '/v1/decisions');
      assert.equal(body.model, 'typesafe-ai/jev');
      assert.ok(JSON.parse(body.input));
      assert.ok(body.questions.every(q => q.type === 'choice' && q.choices.every(c => c.value && c.description)));
    } else assert.equal(req.headers.get('ai-language-model-id'), 'openai/gpt-4.1-nano');
  }
  assert.deepEqual(
    requests[0].body.questions.find(q => q.name === 'read').choices.find(c => c.value === 'stock'),
    {
      value: 'stock',
      description: 'Read the current bottle count for a SKU',
    },
  );
  assert.match(JSON.stringify(requests[3].body.prompt), /count/);
  assert.deepEqual(
    result.usage.calls.map(s => s.stage),
    ['classify', 'generate', 'review', 'generate', 'review'],
  );
  assert.equal(result.usage.totalTokens, 21);
  assert.deepEqual(
    result.usage.calls.filter(c => c.stage !== 'generate').map(c => c.cachedInputTokens),
    [1, 1, 1],
  );
  assert.ok(Math.abs(result.usage.cost - 0.007) < 1e-9);
});

const question = {
  type: 'choice',
  instructions: 'Route',
  criteria: { routine: 'Simple', reasoning: 'Complex' },
};
const decision = { state: { text: 'Example' }, questions: { difficulty: question } };
const usage = {
  input_tokens: 2,
  input_tokens_details: { cached_tokens: 1 },
  output_tokens: 1,
  total_tokens: 3,
};
const valid = { name: 'difficulty', type: 'choice', choice: 'routine', confidence: 0.99 };

test('refusal, unknown names and conflicting decisions never lose billed usage', async t => {
  const { jev } = vercelGateway('test');
  const responses = [
    [{ type: 'refusal', name: 'difficulty' }],
    [{ ...valid, name: 'unknown' }],
    [valid, { ...valid, choice: 'reasoning' }],
    null,
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ answers: responses.shift(), usage }));
  while (responses.length) {
    const result = await jev(decision);
    assert.equal(result.tokens, 3);
    assert.equal(result.cachedInputTokens, 1);
    assert.equal(result.cost, undefined);
    assert.equal(result.answers.difficulty?.choice, undefined);
  }
});

test('invalid credentials, transport failures and missing usage cannot approve a decision', async t => {
  assert.throws(() => vercelGateway(' '), /key/);
  const { jev } = vercelGateway('test');
  const responses = [
    new Response(null, { status: 429 }),
    new Response('invalid'),
    Response.json({ answers: [valid] }),
    Response.json({ answers: [valid], usage: { input_tokens: -1, output_tokens: 2 } }),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    if (!responses.length) throw new TypeError('offline');
    return responses.shift();
  });
  for (let i = 0; i < 5; i++) assert.equal((await jev(decision))?.answers, undefined);
});

test('total-only decision usage preserves charges without fabricating a price or token breakdown', async t => {
  const { jev } = vercelGateway('test');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ usage: { total_tokens: 17 }, answers: [valid] }));
  const result = await jev(decision);
  assert.equal(result.tokens, 17);
  assert.equal(result.inputTokens, undefined);
  assert.equal(result.outputTokens, undefined);
  assert.equal(result.cost, undefined);
});

test('a refused review cannot authorize an action even with a valid classification', async t => {
  let approved = 0;
  let writes = 0;
  const { tool, ToolKind } = await import('@agent-inside/core');
  const { z } = await import('zod');
  const reserve = tool({
    kind: ToolKind.Action,
    description: 'Reserve',
    inputSchema: z.object({}),
    approval: 'not_required',
    preview: () => {
      approved++;
      return { revision: '1', summary: 'Reserve', changes: {} };
    },
    execute: () => ++writes,
  });
  let refused = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const body = await new Request(input, init).json();
    if (body.questions) {
      if (body.questions.some(q => q.name === 'review')) refused++;
      return Response.json({
        usage,
        answers: body.questions.map(q => (q.name === 'difficulty' ? valid : { type: 'refusal', name: q.name })),
      });
    }
    return Response.json({
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'reserve', input: '{}' }],
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      warnings: [],
    });
  });
  const result = await createAgent({ model: aiSdk(vercelGateway('test')), tools: { reserve } }).run('reserve');
  assert.ok(refused > 0);
  assert.equal(approved, 0);
  assert.equal(writes, 0);
  assert.equal(result.usage.cost, null);
  assert.equal(
    result.usage.calls.filter(sample => sample.stage === 'review').reduce((n, s) => n + s.tokens, 0),
    refused * 3,
  );
});

test('failed decisions keep partial counts and gateway charges without accepting answers', async t => {
  const { jev } = vercelGateway('test');
  for (const [status, usage, tokens] of [
    [200, { input_tokens: 22 }, 22],
    [503, { total_tokens: 11 }, 11],
    [200, undefined, 0],
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ answers: [valid], usage, provider_metadata: { gateway: { cost: 0.01 } } }, { status }),
    );
    const result = await jev(decision);
    assert.equal(result.answers, undefined);
    assert.equal(result.usage.tokens, tokens);
    assert.equal(result.usage.cost, 0.01);
    mock.mock.restore();
  }
});
