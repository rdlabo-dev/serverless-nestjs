// Exercise real provider serializers. The injected transport never contacts a model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { aiSdkDecisions } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { z } from 'zod';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createVertex } from '@ai-sdk/google-vertex';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';

globalThis.fetch = () => assert.fail('Unmocked fetch');

const jpeg =
  '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function image(mediaType, data) {
  return {
    type: 'image',
    mediaType,
    data: Uint8Array.from(Buffer.from(data, 'base64')),
  };
}
const first = image('image/jpeg', jpeg);
const second = image('image/png', png);
// One silent 16-bit PCM sample at 8 kHz.
const wav = 'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
const audio = { type: 'audio', mediaType: 'audio/wav', data: Uint8Array.from(Buffer.from(wav, 'base64')) };
const question = { type: 'text', text: 'Reserve the labeled item.' };
const media = { mediaTypes: ['image/jpeg', 'image/png', 'audio/wav'], maxBytes: 1024 };
const args = { sku: 'lot-42' };
const call = { name: 'reserve', arguments: JSON.stringify(args) };
const usage = { input_tokens: 3, output_tokens: 1 };

function chat(text) {
  const message = text
    ? { content: text }
    : {
        content: null,
        tool_calls: [{ type: 'function', id: 'call_1', function: call }],
      };
  return {
    id: 'chat-1',
    model: 'gpt-6-luna',
    created: 1,
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: text ? 'stop' : 'tool_calls' }],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  };
}
function responses(text) {
  return {
    id: 'resp_1',
    created_at: 1,
    model: 'gpt-6-luna',
    status: 'completed',
    usage,
    output: [
      text
        ? {
            type: 'message',
            role: 'assistant',
            id: 'msg_1',
            content: [{ type: 'output_text', text, annotations: [] }],
          }
        : { type: 'function_call', id: 'fc_1', call_id: 'call_1', ...call },
    ],
  };
}
function anthropic(text) {
  return {
    type: 'message',
    id: 'msg_1',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    stop_reason: text ? 'end_turn' : 'tool_use',
    usage,
    content: [text ? { type: 'text', text } : { type: 'tool_use', id: 'toolu_1', name: call.name, input: args }],
  };
}
function google(text) {
  const part = text ? { text } : { functionCall: { name: call.name, args } };
  return {
    candidates: [{ index: 0, content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 },
  };
}
const cases = [
  ['OpenAI Chat', o => createOpenAI(o).chat('gpt-6-luna'), chat],
  ['OpenAI Responses', o => createOpenAI(o).responses('gpt-6-luna'), responses],
  ['Gemini', o => createGoogleGenerativeAI(o)('gemini-2.5-flash'), google],
  ['Vertex Express', o => createVertex(o)('gemini-2.5-flash'), google],
  ['Anthropic', o => createAnthropic(o)('claude-sonnet-4-5'), anthropic],
  ['OpenRouter', o => createOpenRouter(o).chat('openai/gpt-6-luna'), chat],
];
function parts(body, protocol) {
  const user = (body.messages ?? body.contents ?? body.input).find(m => m.role === 'user');
  return (user.content ?? user.parts).map(p => {
    if (p.text !== undefined) return p.text;
    if (protocol === google) return [p.inlineData.mimeType, p.inlineData.data];
    if (p.type === 'input_audio') return ['audio/' + p.input_audio.format, p.input_audio.data];
    if (protocol === anthropic) {
      assert.equal(p.source.type, 'base64');
      return [p.source.media_type, p.source.data];
    }
    assert.equal(p.type, protocol === chat ? 'image_url' : 'input_image');
    const url = protocol === chat ? p.image_url.url : p.image_url;
    assert.ok(url.startsWith('data:'));
    return url.slice('data:'.length).split(';base64,');
  });
}

for (const [name, build, protocol] of cases) {
  for (const [label, attachments, invalidReview] of [
    ...([chat, google].includes(protocol) ? [['WAV', [audio]]] : []),
    ['JPEG', [first]],
    ['PNG', [second]],
    ['mixed', [first, second]],
    ['invalid action review', [second, first], true],
  ]) {
    test(name + ' ' + label, async () => {
      const content = [attachments[0], question, ...attachments.slice(1)];
      const requests = [],
        steps = [],
        routing = [];
      function model(stage) {
        return build({
          apiKey: 'fixture',
          baseURL: 'https://offline.invalid/v1',
          async fetch(url, init) {
            requests.push(JSON.parse(init.body));
            const review = invalidReview ? '{"review":"unknown"}' : '{"review":"accept"}';
            const text = stage === 'review' ? review : steps.length ? 'Reserved.' : undefined;
            steps.push(stage);
            return Response.json(protocol(text));
          },
        });
      }
      const generation = model('generate');
      const provider = {
        models: { routine: generation, reasoning: generation, advanced: generation },
        media: { [generation.modelId]: media },
        reviewMedia: { ...media, decide: aiSdkDecisions(model('review')) },
        async jev(input) {
          routing.push(input);
          return { tokens: 1, answers: { difficulty: { type: 'choice', choice: 'routine', confidence: 1 } } };
        },
      };
      const reserve = tool({
        kind: 'action',
        description: 'Reserve item',
        inputSchema: z.object({ sku: z.string() }),
        approval: 'not_required',
        preview: () => ({ revision: 'private-version', summary: 'Confirm reservation', changes: {} }),
        execute(input, { expectedVersion }) {
          assert.equal(expectedVersion, 'private-version');
          assert.deepEqual(input, args);
          steps.push('write');
          return { receipt: 'order-123' };
        },
      });
      const result = await createAgent({ model: aiSdk(provider), tools: { reserve } }).run({ content });
      assert.ok(routing.length);
      for (const input of routing) assert.equal(input.media, undefined);
      for (const bytes of [jpeg, png, wav]) assert.ok(!JSON.stringify(routing).includes(bytes));
      if (invalidReview) {
        assert.deepEqual(steps, ['generate', 'review']);
        assert.notEqual(result.finishReason, 'completed');
        return;
      }
      assert.deepEqual(steps, ['generate', 'review', 'write'], result.finishReason);
      assert.equal(result.finishReason, 'completed');
      assert.equal(result.text, 'Action completed.');
      assert.match(JSON.stringify(requests[0].tools), /reserve/);
      assert.equal(requests.length, 2);
      assert.match(JSON.stringify(requests[0].tools), /"sku"/);
      assert.doesNotMatch(JSON.stringify(requests), /order-123|private-version|Confirm reservation|idempotencyKey/);
      const expected = content.map(p => p.text ?? [p.mediaType, Buffer.from(p.data).toString('base64')]);
      for (const [i, body] of requests.entries()) {
        const sent = parts(body, protocol);
        if (i === 1) {
          const review = JSON.parse(sent.shift());
          assert.ok(review.state.proposal.calls);
        }
        assert.deepEqual(sent, expected);
      }
    });
  }
}
