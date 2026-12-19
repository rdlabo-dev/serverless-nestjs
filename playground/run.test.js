import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from './run.js';
import { partySize } from './guests.js';

test('scripted input only accepts unambiguous party sizes', () => {
  for (const input of ['0', '-1', '7 pm', 'order 5', '4 or 5', 'book for 2', '5 tomorrow']) {
    assert.equal(partySize(input), null);
  }
  assert.equal(partySize('4名'), 4);
});

for (const [question, times] of [
  ['A table for four tonight?', ['7 pm', '8 pm']],
  ['5 guests', ['8 pm']],
  ['8', []],
]) {
  test(question, async () => {
    const trace = await run('restaurant', question);
    assert.deepEqual(trace.result, times);
    assert.equal(trace.model[0].name, 'tables');
    assert.equal(trace.reviews[0].state.question, question);
    assert.ok(trace.answer.includes(times.length ? times.join(' or ') : 'No tables'));
  });
}

test('a previous run retains its own proposal and answer', async () => {
  const first = await run('restaurant', '4 guests');
  const second = await run('restaurant', '8 guests');
  for (const trace of [first, second]) {
    assert.deepEqual(trace.reviews[0].state.proposal.calls[0].args, trace.args);
    assert.equal(trace.reviews[1].state.proposal.answer, trace.answer);
    assert.deepEqual(
      trace.reviews.map(r => r.decision),
      ['accept', 'accept'],
    );
  }
  assert.notDeepEqual(first.result, second.result);
});

test('inventory exposes only stock and handles zero availability', async () => {
  for (const [question, count] of [
    ['How many bottles of red?', 12],
    ['Blue', 8],
    ['White', 0],
    ['Rosé', 0],
  ]) {
    const trace = await run('inventory', question);
    assert.deepEqual(trace.result, { count });
    assert.deepEqual(
      trace.model.map(tool => tool.name),
      ['stock'],
    );
    if (!count) assert.match(trace.answer, /out of stock/);
  }
});

test('demo inputs cannot trigger the other lookup', async () => {
  assert.equal(await run('inventory', '5 guests'), null);
  assert.equal(await run('restaurant', 'red'), null);
});

test('chat executes once and browsing definitions never runs a tool', async t => {
  const { demos } = await import('./demos.js');
  const { tool, ToolKind } = await import('@agent-inside/core');
  const { z } = await import('zod');
  const { inspectDefinitions } = await import('./src/trace.ts');
  const { default: definitions } = await import('./src/definitions.json', { with: { type: 'json' } });
  const { tools } = demos.restaurant;
  const original = tools.tables;
  t.after(() => {
    tools.tables = original;
  });
  const execute = t.mock.fn(() => ['7 pm']);
  tools.tables = tool({
    kind: ToolKind.Read,
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int() }),
    outputSchema: z.array(z.string()),
    execute,
  });
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw Error('Unexpected network request');
  });
  inspectDefinitions(definitions.restaurant);
  assert.equal(execute.mock.callCount(), 0);
  const trace = await run('restaurant', '4 guests');
  assert.deepEqual(trace.result, ['7 pm']);
  assert.equal('call' in trace || 'list' in trace, false);
  const preview = inspectDefinitions(definitions.restaurant);
  assert.deepEqual(JSON.parse(preview.json), definitions.restaurant);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
});

test('MCP definitions preserve the SDK output shapes for each demo', async () => {
  const { default: definitions } = await import('./src/definitions.json', { with: { type: 'json' } });
  const [tables] = definitions.restaurant;
  const [stock] = definitions.inventory;
  assert.equal(tables.name, 'tables');
  assert.equal(tables.inputSchema.properties.guests.minimum, 1);
  assert.equal(tables.outputSchema.properties.result.items.type, 'string');
  assert.equal(stock.name, 'stock');
  assert.equal(stock.outputSchema.properties.count.type, 'integer');
  for (const tool of [tables, stock]) assert.equal(tool.annotations.readOnlyHint, true);
});

test('the displayed TypeScript files type-check together for all demos', async t => {
  const { copyFileSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { setupExample } = await import('./src/examples.ts');
  const { demos } = await import('./demos.js');
  const sources = [];
  for (const [id, demo] of Object.entries(demos)) {
    const dir = mkdtempSync('check-' + id + '-');
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    copyFileSync(demo.source + '.js', dir + '/tools.ts');
    for (const file of ['agent', 'mcp']) {
      const path = dir + '/' + file + '.ts';
      writeFileSync(path, setupExample(file, 'ts', id));
      sources.push(path);
    }
  }
  execFileSync(
    process.execPath,
    [
      'node_modules/typescript/bin/tsc',
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'preserve',
      ...sources,
    ],
    { stdio: 'inherit' },
  );
});

test('walkthrough uses thread history, rejects blue, and blocks writes and over-budget turns', async () => {
  const { createSession } = await import('./run.js');
  const session = createSession('walkthrough');
  const first = await session.ask('Check red');
  assert.deepEqual(
    first.reviews.map(r => r.decision),
    ['arguments', 'accept', 'accept'],
  );
  assert.equal(first.usage.totalTokens, 25);
  assert.equal(first.events.filter(e => e.type === 'tool.completed').length, 1);
  assert.match((await session.ask('Use six')).answer, /Six bottles/);
  assert.equal(await createSession('walkthrough').ask('Use six'), null);
  assert.match((await session.ask('Cases')).answer, /Two cases/);
  const preview = await session.ask('Preview');
  assert.match(preview.answer, /11 bottles/);
  assert.equal('revision' in preview.result, false);
  const reserve = await session.ask('Reserve');
  assert.equal(reserve.finishReason, 'interrupted');
  assert.deepEqual(reserve.result, preview.result);
  assert.match(reserve.answer, /from 12 to 11 bottles.*Reserve one red bottle\?.*No action taken/);
  assert.equal((await session.ask('Budget')).status, 429);
});

test('shared session can read both authorized tools', async () => {
  const { createSession } = await import('./run.js');
  const session = createSession('shared');
  assert.deepEqual((await session.ask('Stock red')).result, { sku: 'red', count: 12 });
  assert.deepEqual((await session.ask('Shortage blue')).result, { sku: 'blue', missing: 12 });
});

for (const name of ['OpenRouter', 'Vercel'])
  test(name + ' only sends on submit and keeps keys out of traces', async t => {
    const { connect, createSession } = await import('./run.js');
    const seen = [];
    const secret = 'fake-playground-test';
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const req = new Request(input, init);
      seen.push([req.url, req.headers.get('authorization')]);
      const { model, questions } = await req.json();
      if (req.url.endsWith('/decisions')) {
        const keys = Array.isArray(questions) ? questions.map(q => q.name) : Object.keys(questions);
        const values = keys.map(name => ({
          name,
          type: 'choice',
          choice: name === 'difficulty' ? 'routine' : name === 'read' ? 'other' : 'accept',
          confidence: 1,
        }));
        return Response.json({
          model,
          answers: Array.isArray(questions) ? values : Object.fromEntries(values.map(({ name, ...v }) => [name, v])),
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      }
      if (name === 'Vercel')
        return Response.json({
          content: [{ type: 'text', text: 'Hello' }],
          finishReason: { unified: 'stop' },
          usage: { inputTokens: { total: 2 }, outputTokens: { total: 1 } },
          warnings: [],
        });
      return Response.json({
        id: 'chat-1',
        model,
        created: 123,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      });
    });
    const provider = await connect(name, secret);
    const session = createSession('inventory', provider);
    createSession('shared', provider);
    assert.throws(() => createSession('walkthrough', provider));
    assert.deepEqual(seen, []);
    const trace = await session.ask('Please say hello');
    assert.equal(trace.answer, 'Hello');
    assert.equal(seen.length, 3);
    for (const [url, key] of seen) {
      assert.equal(new URL(url).hostname, name === 'OpenRouter' ? 'openrouter.ai' : 'ai-gateway.vercel.sh');
      assert.equal(key, 'Bearer ' + secret);
    }
    assert.ok(!JSON.stringify(trace).includes(secret));
  });

test('local login protects callback, binds PKCE and blocks cross-origin access', async t => {
  const { localServer } = await import('./chatgpt.js');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const dir = await mkdtemp('/tmp/agent-playground-');
  const server = await localServer(dir);
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (path, from = origin) =>
    fetch(origin + path, { method: 'POST', redirect: 'manual', headers: { origin: from } });
  assert.equal((await post('/auth/start', 'https://example.org')).status, 400);
  assert.equal((await post('/ask')).status, 400);
  const start = await post('/auth/start');
  const url = new URL(start.headers.get('location'));
  assert.equal(url.origin, 'https://auth.openai.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/callback');
  assert.equal((await fetch(origin + '/auth/callback?state=bad&code=x')).status, 400);
  assert.equal((await post('/auth/claim')).status, 400);
});

test('ChatGPT adapter consumes completed Responses streams without storing responses', async t => {
  const { chatProvider } = await import('./chatgpt.js');
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    const response = {
      id: 'resp_test',
      model: 'example',
      created_at: 123,
      output: [
        {
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Hello', annotations: [] }],
        },
      ],
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
    };
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n');
  });
  const model = chatProvider('test', 'example').model();
  const result = await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
  assert.equal(result.content[0].text, 'Hello');
});

test('local OAuth accepts only verified plan grants and issues a one-time session', async t => {
  const { localServer } = await import('./chatgpt.js');
  const { generateKeyPair, SignJWT } = await import('jose');
  const { mkdtemp, rm, readFile } = await import('node:fs/promises');
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const dir = await mkdtemp('/tmp/agent-oauth-');
  const server = await localServer(dir, publicKey);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const local = globalThis.fetch;
  const post = (path, headers = {}) =>
    local(origin + path, { method: 'POST', headers: { origin, ...headers }, redirect: 'manual' });
  let nonce,
    scope = 'openid',
    catalogs = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.openai.com/v1/models') {
      catalogs++;
      assert.equal(options.headers.Authorization, 'Bearer fake-access');
      return Response.json({
        models: [{ slug: 'hidden' }, { slug: 'demo', display_name: 'Demo', visibility: 'list' }],
      });
    }
    assert.equal(url, 'https://auth.openai.com/api/accounts/oauth/token');
    assert.equal(options.body.get('client_id'), 'issued');
    const id_token = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject('test')
      .setAudience('issued')
      .setIssuer('https://auth.openai.com')
      .setExpirationTime('5m')
      .sign(privateKey);
    return Response.json({ id_token, scope, access_token: 'fake-access', expires_in: 120 });
  });
  async function login() {
    const start = await post('/auth/start');
    const params = new URL(start.headers.get('location')).searchParams;
    nonce = params.get('nonce');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    return local(origin + '/auth/callback?client_id=issued&code=fake&state=' + params.get('state'), {
      headers: { cookie },
      redirect: 'manual',
    });
  }
  assert.equal((await login()).status, 400);
  assert.equal(catalogs, 0);
  scope += ' chatgpt.tokens.use.direct';
  const callback = await login();
  assert.equal(callback.status, 303);
  const cookie = callback.headers.get('set-cookie').split(';')[0];
  const claimed = await (await post('/auth/claim', { cookie })).json();
  assert.deepEqual(claimed.models, [{ slug: 'demo', display_name: 'Demo' }]);
  assert.ok(!JSON.stringify(claimed).includes('fake-access'));
  assert.ok(!(await readFile(dir + '/registration.json', 'utf8')).includes('fake-access'));
  assert.equal((await post('/auth/claim', { cookie })).status, 400);
  const authorization = 'Bearer ' + claimed.id;
  assert.equal((await post('/logout', { authorization })).status, 200);
  assert.equal((await post('/logout', { authorization })).status, 400);
});

test('walkthrough commands remain ordinary SKUs outside the walkthrough', async () => {
  for (const demo of ['inventory', 'shared']) {
    const trace = await run(demo, 'Cases');
    assert.equal(trace.finishReason, 'completed');
    assert.equal(trace.args.sku, 'cases');
    assert.equal(trace.result.count, 0);
    assert.equal(trace.events.find(e => e.type === 'route.selected').difficulty, 'routine');
  }
});
