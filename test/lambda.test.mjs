import assert from 'node:assert/strict';
import test from 'node:test';
import { handler } from '../dist/index.js';

function invoke(path) {
  return handler(
    {
      resource: path === '/' ? '/' : '/{proxy+}',
      path,
      pathParameters: path === '/' ? null : { proxy: path.slice(1) },
      httpMethod: 'GET',
      headers: { host: 'localhost', origin: 'https://example.org' },
      requestContext: { apiId: 'local', identity: { sourceIp: '127.0.0.1' } },
      body: null,
      isBase64Encoded: false,
    },
    {},
  );
}

test('API Gateway REST events reach Nest across cold and warm invocations', async () => {
  const root = await invoke('/');
  assert.equal(root.statusCode, 200);
  assert.equal(root.body, 'Hello World!');
  assert.deepEqual(root.multiValueHeaders['access-control-allow-origin'], [
    '*',
  ]);
  const missing = await invoke('/not-found');
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.body).statusCode, 404);
  assert.equal((await invoke('/')).body, root.body);
});
