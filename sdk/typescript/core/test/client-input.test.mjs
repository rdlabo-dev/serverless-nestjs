import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentClient } from '@agent-inside/core/client';
import { readAgentRequest } from '@agent-inside/core';

const endpoint = 'https://example.com/agent';
function ok() {
  return Response.json({
    data: { text: 'Done', finishReason: 'completed' },
    meta: { threadId: null, usage: { totalTokens: 3 } },
  });
}

test('text keeps the JSON body and context, including literal attachment placeholders', async () => {
  const client = createAgentClient({
    endpoint,
    async fetch(url, init) {
      const request = new Request(url, init);
      assert.equal(request.headers.get('content-type'), 'application/json');
      assert.deepEqual(await request.clone().json(), { shop: 2, message: '[image attachment]' });
      assert.deepEqual(await readAgentRequest(request), {
        message: '[image attachment]',
        context: { shop: 2 },
      });
      return ok();
    },
  });
  await client.send('[image attachment]', { context: { shop: 2, message: 'shadow' } });
});

test('multipart preserves ordered input and snapshots views before preparing text history', async () => {
  const content = [
    { type: 'text', text: 'Inspect\nthis' },
    { type: 'image', mediaType: 'image/png', data: new Uint8Array([0, 1, 2, 3]).subarray(1, 3) },
    { type: 'audio', mediaType: 'audio/wav', data: new Uint8Array([4, 5]) },
    { type: 'text', text: 'and compare' },
    { type: 'file', mediaType: 'application/pdf', data: new Uint8Array([6, 7]) },
  ];
  const expected = structuredClone(content);
  let advanced = 0;
  const client = createAgentClient({
    endpoint,
    headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
    history: {
      async prepare(message, context) {
        assert.equal(message, 'Inspect\nthis\n[image attachment]\n[audio attachment]\nand compare\n[file attachment]');
        assert.deepEqual(context, { shop: 2 });
        return {
          body: { ...context, message, history: ['Earlier'] },
          transcript: {
            advance() {
              advanced++;
            },
          },
        };
      },
    },
    async fetch(url, init) {
      const request = new Request(url, init);
      assert.equal(request.headers.get('authorization'), 'Bearer test');
      assert.match(request.headers.get('content-type'), /^multipart\/form-data; boundary=/);
      assert.deepEqual(await readAgentRequest(request), {
        message: { content: expected },
        context: { shop: 2, history: ['Earlier'] },
      });
      return ok();
    },
  });
  const result = client.send({ content }, { context: { shop: 2 } });
  content[1].data.fill(0);
  content.reverse();
  assert.equal((await result).data.text, 'Done');
  assert.equal(advanced, 1);
});

test('missing, duplicated, unexpected and mismatched file fields fail before dispatch', async () => {
  const image = { type: 'image', mediaType: 'image/png' };
  const body = JSON.stringify({ message: { content: [image] } });
  const png = new Blob(['a'], { type: 'image/png' });
  for (const files of [
    [],
    [png, png],
    [new Blob(['a'], { type: 'image/jpeg' })],
    [new Blob([], { type: 'image/png' })],
  ]) {
    const form = new FormData();
    form.append('body', body);
    for (const file of files) form.append('part-0', file);
    await assert.rejects(readAgentRequest(new Request(endpoint, { method: 'POST', body: form })));
  }
  const form = new FormData();
  form.append('body', body);
  form.append('part-0', png);
  form.append('unexpected', 'extra');
  await assert.rejects(readAgentRequest(new Request(endpoint, { method: 'POST', body: form })));
  await assert.rejects(
    readAgentRequest(
      new Request(endpoint, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
});

test('invalid inputs never enter history or fetch', async () => {
  const client = createAgentClient({ endpoint, history: { prepare: assert.fail }, fetch: assert.fail });
  const image = { type: 'image', mediaType: 'image/png', data: new Uint8Array([1]) };
  for (const content of [
    [],
    Array(33).fill(image),
    [{ ...image, mediaType: 'audio/wav' }],
    [{ ...image, data: new Uint8Array(10 * 1024 * 1024 + 1) }],
  ]) {
    await assert.rejects(client.send({ content }), /Invalid agent input/);
  }
});
