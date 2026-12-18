import assert from 'node:assert/strict';
import { handler } from '../dist/index.js';

async function invoke(path, token, body) {
  const httpMethod = body ? 'POST' : 'GET';
  const headers = {
    host: 'localhost',
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (token) headers.authorization = 'Bearer ' + token;
  const result = await handler(
    {
      path,
      httpMethod,
      headers,
      requestContext: { identity: { sourceIp: '127.0.0.1' } },
      body: JSON.stringify(body) ?? null,
      isBase64Encoded: false,
    },
    {},
  );
  const content = result.isBase64Encoded ? Buffer.from(result.body, 'base64').toString() : result.body;
  return { status: result.statusCode, content };
}

assert.deepEqual(await invoke('/'), { status: 200, content: 'Hello World!' });
if (process.env.ENABLE_INVENTORY !== '1') {
  assert.equal((await invoke('/chat', null, { message: 'red' })).status, 404);
  assert.equal((await invoke('/mcp', null, {})).status, 404);
} else {
  const rpc = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'stock', arguments: { sku: 'red' } },
  };
  const chat = { message: 'red' };
  assert.equal((await invoke('/chat', undefined, chat)).status, 401);
  assert.equal((await invoke('/mcp', undefined, rpc)).status, 401);
  process.env.DEMO_CHAT_EAST = crypto.randomUUID();
  process.env.DEMO_MCP_EAST = crypto.randomUUID();
  process.env.DEMO_CHAT_WEST = crypto.randomUUID();
  process.env.DEMO_MCP_WEST = crypto.randomUUID();
  assert.equal((await invoke('/chat', process.env.DEMO_MCP_EAST, chat)).status, 401);
  assert.equal((await invoke('/mcp', process.env.DEMO_CHAT_EAST, rpc)).status, 401);
  for (const [shop, count] of [
    ['EAST', 12],
    ['WEST', 8],
    ['EAST', 12],
  ]) {
    const response = await invoke('/chat', process.env['DEMO_CHAT_' + shop], chat);
    assert.equal(response.status, 200, response.content);
    assert.equal(JSON.parse(response.content).data.text, 'red: ' + count + ' bottles');
    const call = await invoke('/mcp', process.env['DEMO_MCP_' + shop], rpc);
    assert.equal(call.status, 200, call.content);
    const data =
      call.content
        .split('\n')
        .find(s => s.startsWith('data:'))
        ?.slice(5) ?? call.content;
    assert.equal(JSON.parse(data).result.structuredContent.count, count);
  }
}
