import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceClient } from '@agent-inside/auth/client';

function view() {
  let current = true,
    state;
  const calls = [];
  const client = workspaceClient({
    url: 'https://example.org/manage',
    headers: async () => ({ authorization: 'app' }),
    isCurrent: () => current,
    onChange: (s) => (state = s),
    fetch: async (url, init) => {
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push(body);
      return Response.json(
        body?.action === 'issue'
          ? { secret: 'once' }
          : body?.action === 'allow'
            ? { redirectTo: 'https://example.org/done' }
            : { tokens: [], pending: [], grants: [] },
      );
    },
  });
  return {
    client,
    calls,
    get state() {
      return state;
    },
    leave() {
      current = false;
    },
  };
}
test('workspace serializes mutations, refreshes and clears a one-time secret', async () => {
  const v = view();
  await v.client.open();
  await Promise.all([v.client.issue(' test '), v.client.issue('second')]);
  assert.equal(v.state.secret, 'once');
  await v.client.update('approve', 'id');
  assert.equal(v.state.secret, '');
  assert.deepEqual(v.calls, [
    null,
    { action: 'issue', label: 'test', write: false, lifetime: 90 },
    null,
    { action: 'approve', id: 'id' },
    null,
  ]);
  v.client.close();
  assert.equal(v.state.connections, null);
});
test('consent stays separate and a changed session cannot receive a redirected response', async () => {
  const v = view();
  await v.client.open('#%3Fclient_id%3Ddemo');
  assert.equal(v.state.connections, null);
  assert.deepEqual(v.calls, [{ action: 'describe', query: '?client_id=demo' }]);
  const result = v.client.decide(true);
  v.leave();
  assert.equal(await result, undefined);
  assert.equal(v.calls.length, 1);
  assert.equal(v.state.consent, null);
});
test('an issued secret cannot arrive after the view closes even when the transport ignores abort', async () => {
  let started, finish;
  const sent = new Promise((resolve) => {
    started = resolve;
  });
  const response = new Promise((resolve) => {
    finish = resolve;
  });
  const states = [];
  const client = workspaceClient({
    url: 'https://example.org/manage',
    headers: async () => ({}),
    isCurrent: () => true,
    onChange: (s) => states.push(s),
    fetch: async () => {
      started();
      return response;
    },
  });
  const issue = client.issue('one');
  await sent;
  client.close();
  finish(Response.json({ secret: 'late' }));
  await issue;
  assert.ok(states.every((s) => !s.secret));
  assert.equal(states.at(-1).busy, false);
});
