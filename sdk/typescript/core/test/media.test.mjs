import { createAgentClient } from '@agent-inside/core/client';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MockLanguageModelV3 } from 'ai/test';
import { createAgent } from './runtime-fixture.mjs';
import { localProvider } from '../../../../examples/typescript/support/local-provider.mjs';

function setup(configure = () => {}) {
  const calls = [],
    decisions = [],
    saved = [],
    events = [];
  function model(modelId) {
    return new MockLanguageModelV3({
      modelId,
      async doGenerate({ prompt }) {
        calls.push({ modelId, prompt });
        return {
          content: [{ type: 'text', text: 'Accepted.' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
          warnings: [],
        };
      },
    });
  }
  const provider = {
    models: { routine: model('small'), reasoning: model('vision'), advanced: model('mixed') },
    media: {
      vision: { mediaTypes: ['image/png'], maxBytes: 8 },
      mixed: { mediaTypes: ['image/png', 'audio/wav', 'application/pdf'], maxBytes: 16 },
    },
    jev(input) {
      decisions.push(input);
      return localProvider.jev(input);
    },
  };
  configure(provider);
  let loads = 0;
  const agent = createAgent({
    provider,

    storage: {
      conversations: {
        async load() {
          loads++;
          return saved.at(-1);
        },
        save: async (_, value) => saved.push(value),
      },
    },
  });
  return { agent, calls, decisions, saved, events, loads: () => loads };
}
function image() {
  return { type: 'image', mediaType: 'image/png', data: new Uint8Array([87, 88, 89, 90]) };
}
test('media stays ordered and private to generation, even when the caller mutates the buffer', async () => {
  const { agent, calls, decisions, saved, events } = setup();
  const part = image();
  const thread = agent.startThread({ scope: ['owner'] });
  const run = thread.runStreamed(
    {
      content: [
        { type: 'text', text: 'Look' },
        part,
        { type: 'text', text: 'Listen' },
        { type: 'audio', mediaType: 'audio/wav', data: new Uint8Array([1, 2]) },
      ],
    },
    { onEvent: e => events.push(e) },
  );
  part.data.fill(0);
  assert.equal((await run.result).text, 'Accepted.');
  assert.equal(calls[0].modelId, 'mixed');
  const parts = calls[0].prompt.at(-1).content;
  assert.deepEqual(
    parts.map(p => p.text ?? p.mediaType),
    ['Look', 'image/png', 'Listen', 'audio/wav'],
  );
  assert.deepEqual([...Buffer.from(parts[1].data, 'base64')], [87, 88, 89, 90]);
  assert.equal((await thread.run('What next?')).text, 'Accepted.');
  assert.ok(saved.length && decisions.length && events.length);
  assert.doesNotMatch(JSON.stringify([saved, decisions, events, calls[1]]), /image\/png|audio\/wav|V1hZWg|87,88,89/);
});
test('unsupported inputs never reach routing, storage or inference', async () => {
  const { agent, calls, decisions, saved, loads } = setup();
  for (const media of [
    { ...image(), mediaType: 'image/gif' },
    { ...image(), data: new Uint8Array(17) },
  ]) {
    await assert.rejects(agent.run({ content: [media] }, { scope: ['owner'] }), /attachments/);
  }
  assert.equal(loads(), 0);
  assert.deepEqual([calls, decisions, saved], [[], [], []]);
});

test('image-only questions select vision while text-only parts retain normal routing', async () => {
  const { agent, calls } = setup();
  const thread = agent.startThread({ scope: ['owner'] });
  assert.equal((await thread.run({ content: [image()] })).text, 'Accepted.');
  assert.equal((await thread.run({ content: [{ type: 'text', text: 'Next' }] })).text, 'Accepted.');
  assert.deepEqual(
    calls.map(c => c.modelId),
    ['vision', 'small'],
  );
});

test('empty or malformed attachments fail before provider work', async () => {
  const { agent, calls, decisions } = setup();
  for (const content of [[], [{ ...image(), mediaType: 'audio/wav' }], [{ ...image(), data: new Uint8Array() }]]) {
    assert.equal((await agent.run({ content }, { scope: ['owner'] })).errorCode, 'invalid_request');
  }
  assert.deepEqual([calls, decisions], [[], []]);
});

test('a MIME-sensitive provider receives the admitted type even with a misleading signature', async () => {
  const { agent, calls } = setup();
  await agent.run({ content: [{ ...image(), data: Buffer.from('GIF89a') }] }, { scope: ['owner'] });
  assert.equal(calls[0].prompt.at(-1).content[0].mediaType, 'image/png');
});

test('different providers cannot share an attachment allowlist entry', () => {
  assert.throws(
    () =>
      setup(({ models }) => {
        models.advanced = new MockLanguageModelV3({ provider: 'external', modelId: 'vision' });
      }),
    /Ambiguous/,
  );
});

test('difficulty cannot be downgraded to satisfy attachment constraints', async () => {
  const { agent, calls } = setup(provider => {
    delete provider.media.mixed;
    provider.jev = async () => ({
      tokens: 1,
      answers: {
        difficulty: { type: 'choice', choice: 'advanced', confidence: 1 },
      },
    });
  });
  const result = await agent.run({ content: [image()] }, { scope: ['owner'] });
  assert.notEqual(result.finishReason, 'completed');
  assert.equal(calls.length, 0);
});

test('model catalogs may expose tiers through prototype getters', async () => {
  const { agent, calls } = setup(provider => {
    const { routine, reasoning, advanced } = provider.models;
    provider.models = new (class {
      get routine() {
        return routine;
      }
      get reasoning() {
        return reasoning;
      }
      get advanced() {
        return advanced;
      }
    })();
  });
  await agent.run('Hello', { scope: ['owner'] });
  assert.equal(calls[0].modelId, 'small');
});

import { actionSdk, lockedStore } from './action-fixture.mjs';
import { ToolKind } from '@agent-inside/core';
import { tool } from '@agent-inside/core';
import { z } from 'zod';

for (const mode of ['valid', 'missing', 'changed', 'expired', 'denied', 'declined', 'recover', 'reconcile']) {
  test('durable media after a restart: ' + mode, async () => {
    const conversations = lockedStore(),
      log = [],
      files = new Map();
    let writes = 0,
      reads = 0;
    const artifacts = {
      async put(key, parts, expiresAt) {
        assert.ok(expiresAt > Date.now());
        files.set(key, parts);
      },
      async get(key) {
        reads++;
        return files.get(key);
      },
    };
    const provider = { ...actionSdk(log), media: { stock: { mediaTypes: ['image/png'], maxBytes: 32 } } };
    const reserve = tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema: z.object({ sku: z.string() }),
      approval: mode === 'reconcile' || mode === 'recover' ? 'not_required' : 'required',
      preview: () => ({ summary: 'Confirm reserve', revision: 'v1', changes: {} }),
      execute() {
        writes++;
        if (mode === 'reconcile') throw Error('lost receipt');
        return { ok: true };
      },
      reconcile: async () => 'completed',
    });
    function create() {
      return createAgent({
        provider,
        tools: { reserve },
        storage: { conversations, artifacts },
        execution: { version: 'v1', interrupts: true, checkpoints: true },
      });
    }
    const scope = ['tenant', 'user'];
    if (mode === 'recover') {
      const save = conversations.save;
      let lost = true;
      conversations.save = async (key, snapshot) => {
        if (lost && !JSON.parse(snapshot).state.execution) {
          lost = false;
          throw Error('lost final save');
        }
        return save(key, snapshot);
      };
    }
    const first = await create().run({ content: [{ type: 'text', text: 'Reserve' }, image()] }, { scope });
    const row = [...conversations.rows.values()][0];
    if (mode === 'reconcile' || mode === 'recover') {
      const thread = create().resumeThread(first.threadId, { scope });
      const runId = row.execution.runId;
      const original = new Map(files);
      files.clear();
      if (mode === 'recover') {
        assert.equal((await thread.recover(runId)).errorCode, 'thread_conflict');
        for (const [key, value] of original) files.set(key, value);
      }
      assert.equal((await thread.recover(runId)).finishReason, 'completed');
      assert.equal(writes, 1);
      assert.equal(reads, mode === 'recover' ? 2 : 0);
      return;
    }
    assert.equal(first.finishReason, 'interrupted');
    assert.doesNotMatch(JSON.stringify(row), /image\/png|V1hZWg|87,88,89/);
    if (mode === 'changed') [...files.values()][0][1].data.fill(1);
    if (mode === 'missing') files.clear();
    if (mode === 'expired') row.execution.attachment.expiresAt = 0;
    const thread = create().resumeThread(first.threadId, { scope: mode === 'denied' ? ['other'] : scope });
    const before = log.length;
    const decision = { interruptId: first.interrupt.interruptId, approved: mode !== 'declined' };
    const result = await thread.resume(decision);
    if (mode === 'valid') {
      assert.equal(result.finishReason, 'completed');
      assert.equal(reads, 1);
      assert.equal(log.length, before);
      assert.equal(result.text, 'Action completed.');
      await thread.resume(decision);
      assert.equal(writes, 1);
    } else {
      assert.equal(reads, ['missing', 'changed'].includes(mode) ? 1 : 0);
      assert.equal(log.length, before);
      assert.equal(writes, 0);
      if (mode !== 'declined') assert.notEqual(result.finishReason, 'completed');
    }
  });
}

for (const phase of ['proposal', 'save', 'write', 'immediate write']) {
  test('expire attachments during ' + phase, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 100000 });
    const log = [],
      events = [],
      conversations = lockedStore();
    let content,
      writes = 0;
    if (phase === 'save') {
      const save = conversations.save;
      conversations.save = async (key, value) => {
        await save(key, value);
        t.mock.timers.tick(61000);
      };
    }
    const reserve = tool({
      kind: ToolKind.Action,
      description: 'Reserve',
      inputSchema: z.object({ sku: z.string() }),
      approval: phase === 'immediate write' ? 'not_required' : 'required',
      preview() {
        if (phase === 'proposal') t.mock.timers.tick(61000);
        return { summary: 'Reserve', revision: 'v1', changes: {} };
      },
      execute() {
        writes++;
        t.mock.timers.tick(61000);
        return { ok: true };
      },
    });
    const thread = createAgent({
      tools: { reserve },

      provider: { ...actionSdk(log), media: { stock: { mediaTypes: ['image/png'], maxBytes: 32 } } },
      storage: {
        conversations,
        artifacts: {
          async put(_, parts) {
            content = parts;
          },
          async get() {
            return content;
          },
        },
      },
      execution: { interrupts: true, checkpoints: true, version: 'v1', ttlMs: 60000 },
    }).startThread({ scope: ['owner'] });
    const result = await thread.run({ content: [image()] }, { onEvent: e => events.push(e.type) });
    if (phase === 'proposal' || phase === 'save') {
      assert.equal(result.errorCode, 'thread_conflict');
      assert.equal(events.includes('interrupt.created'), false);
      assert.equal(conversations.rows.size, phase === 'save' ? 1 : 0);
      if (phase === 'save') {
        const next = await thread.run('Next');
        assert.equal(next.finishReason, 'completed');
      }
    } else {
      const final =
        phase === 'write' ? await thread.resume({ interruptId: result.interrupt.interruptId, approved: true }) : result;
      assert.equal(final.finishReason, 'completed');
      assert.equal(final.text, 'Action completed.');
      assert.equal(writes, 1);
      assert.equal([...conversations.rows.values()][0].execution, undefined);
      assert.equal(log.filter(Array.isArray).length, 1);
    }
  });
}

class MockLanguageModelV2 extends MockLanguageModelV3 {
  specificationVersion = 'v2';
}
for (const [Model, warning, write] of [
  [MockLanguageModelV3, { type: 'unsupported', feature: 'file' }, false],
  [MockLanguageModelV3, { type: 'unsupported', feature: 'image' }, true],
  [MockLanguageModelV2, { type: 'unsupported-setting', setting: 'file' }, true],
  [MockLanguageModelV2, { type: 'unsupported-tool', tool: { type: 'function', name: 'reserve' } }, true],
]) {
  test('unsupported attachment stops ' + (write ? 'writes' : 'answers') + ' with ' + warning.type, async () => {
    let calls = 0;
    let approvals = 0;
    let writes = 0;
    let stream;
    let steered;
    const model = new Model({
      modelId: 'vision',
      async doGenerate() {
        calls++;
        if (write && calls === 1) steered = stream.steer('Continue');
        return {
          content: [
            write
              ? { type: 'tool-call', toolCallId: '1', toolName: 'reserve', input: '{}' }
              : { type: 'text', text: 'Unverified' },
          ],
          finishReason: Model === MockLanguageModelV2 ? 'tool-calls' : { unified: write ? 'tool-calls' : 'stop' },
          usage:
            Model === MockLanguageModelV2
              ? { inputTokens: 5, outputTokens: 2, totalTokens: 7 }
              : { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
          warnings: calls === 1 ? [warning] : [],
        };
      },
    });
    const agent = createAgent({
      provider: {
        models: { routine: model, reasoning: model, advanced: model },
        media: { vision: { mediaTypes: ['image/png'], maxBytes: 8 } },
        jev: localProvider.jev,
      },
      tools: {
        reserve: tool({
          kind: 'action',
          description: 'Reserve',
          inputSchema: z.object({}),
          approval() {
            approvals++;
            return 'not_required';
          },
          preview: () => ({ revision: '1', summary: 'Reserve', changes: {} }),
          execute() {
            writes++;
          },
        }),
      },
    });
    stream = agent.runStreamed({ content: [image()] });
    const result = await stream.result;
    if (write) assert.equal(steered, true);
    assert.notEqual(result.finishReason, 'completed');
    assert.equal(result.usage.calls.find(c => c.stage === 'generate').tokens, 7);
    assert.deepEqual({ calls, approvals, writes }, { calls: 1, approvals: 0, writes: 0 });
  });
}

test('multipart requests preserve part order and reject untrusted options before inference', async () => {
  const { agent, calls } = setup();
  const client = createAgentClient({
    endpoint: 'https://example.test/chat',
    fetch: (url, init) => agent.runStreamed(new Request(url, init), { scope: ['owner'] }).toResponse(),
  });
  const input = { content: [{ type: 'text', text: 'Inspect' }, image()] };
  await assert.rejects(client.send(input, { context: { allowedTools: ['write'] } }), { status: 400 });
  await assert.rejects(client.send({ content: [{ ...image(), mediaType: 'image/gif' }] }), { status: 415 });
  assert.equal(calls.length, 0);
  assert.equal((await client.send(input)).data.text, 'Accepted.');
  assert.equal(calls.length, 1);
  const parts = calls[0].prompt.at(-1).content;
  assert.deepEqual(
    parts.map(p => p.text ?? p.mediaType),
    ['Inspect', 'image/png'],
  );
  assert.deepEqual([...Buffer.from(parts[1].data, 'base64')], [...image().data]);
});
