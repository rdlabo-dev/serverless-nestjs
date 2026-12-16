import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceClient } from '@agent-inside/auth/client';
import { tokenOptions } from '../dist/workspace-policy.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const defaults = { label: '', write: false, lifetime: 90 };
const policy = tokenOptions(['tokens.issue', 'workspace.read']);
const data = {
  endpoint: 'https://shop.example/mcp',
  tokenOptions: policy,
  approvalMinutes: 5,
  tokens: [{ id: 'same', label: 'handheld', expiresAt: null, scopes: ['workspace.read', 'reports.read'] }],
  grants: [{ id: 'same', clientId: 'oauth', scope: ['workspace.write', 'tokens.issue', 'expenses.submit'] }],
  pending: [{ id: 'receipt' }],
};
function view(override = {}) {
  let state,
    current = true;
  const calls = [];
  const client = createWorkspaceClient({
    url: 'https://example.org/manage',
    authenticate: async () => ({ name: 'A' }),
    account: (user) => user.name,
    headers: async () => ({ authorization: 'app' }),
    isCurrent: () => current,
    watch: () => () => {},
    onChange: (s) => {
      state = s;
    },
    fetch: async (url, init) => {
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push(body);
      if (body?.action === 'describe') return Response.json({ scope: ['workspace.write', 'expenses.submit'] });
      if (body?.action === 'allow') return Response.json({ redirectTo: 'https://example.org/done' });
      return Response.json(body?.action === 'issue' ? { secret: 'once' } : data);
    },
    ...override,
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
test('only permissions and lifetimes allowed by the server are offered', async () => {
  assert.equal(tokenOptions(['workspace.read']), null);
  assert.equal(tokenOptions(['tokens.issue']), null);
  assert.deepEqual(policy.lifetimes, [7, 30, 90]);
  assert.deepEqual(policy.defaults, defaults);
  assert.equal(policy.canWrite, false);
  const v = view();
  await v.client.open();
  await v.client.withIssuer(async (issuer) => {
    for (const form of [{ write: true }, { lifetime: 'never' }, { label: ' ' }, { label: 'x'.repeat(81) }]) {
      await issuer.issue({ ...defaults, label: 'x', ...form });
      assert.equal(v.state.failed, true);
    }
  });
  assert.deepEqual(v.calls, [null]);
});
test('issue once, suppress concurrent requests and discard the secret when the dialog closes', async () => {
  const v = view();
  await v.client.open();
  let stale, dialog;
  await v.client.withIssuer(async (issuer) => {
    stale = issuer;
    issuer.subscribe((value) => (dialog = value));
    const send = () => issuer.issue({ ...defaults, label: ' test ' });
    await Promise.all([send(), send()]);
    await send();
    assert.equal(dialog.secret, 'once');
    assert.ok(!('secret' in v.state));
    assert.equal(issuer.canDismiss(false), false);
    assert.equal(issuer.canDismiss(true), true);
  });
  assert.equal(dialog, null);
  await stale.issue({ ...defaults, label: 'second' });
  assert.ok(v.calls[1].requestId);
  assert.deepEqual(v.calls, [
    null,
    { action: 'issue', requestId: v.calls[1].requestId, label: 'test', write: false, lifetime: 90 },
    null,
  ]);
});
test('old approval and connection handles cannot target a new login with matching IDs', async () => {
  const v = view();
  await v.client.open();
  const { items, pending } = v.state.connections;
  assert.deepEqual(items[0].scopes, data.grants[0].scope);
  assert.deepEqual(items[1].scopes, data.tokens[0].scopes);
  assert.equal(items[0].canWrite, true);
  assert.equal(items[0].canIssue, true);
  assert.equal(items[1].canWrite, false);
  await v.client.open();
  await v.client.revoke(items[0]);
  await v.client.approve(pending[0]);
  assert.deepEqual(v.calls, [null, null]);
  await v.client.revoke(v.state.connections.items[0]);
  await v.client.revoke(v.state.connections.items[1]);
  await v.client.approve(v.state.connections.pending[0]);
  await v.client.decline(v.state.connections.pending[0]);
  assert.deepEqual(
    v.calls.filter(Boolean).map((v) => v.action),
    ['revokeGrant', 'revokeToken', 'approve', 'decline'],
  );
});
test('consent stays separate and a changed session cannot receive a redirect', async () => {
  const v = view();
  await v.client.open('#%3Fclient_id%3Ddemo');
  assert.equal(v.state.connections, null);
  assert.deepEqual(v.state.consent.requestedScopes, ['workspace.write', 'expenses.submit']);
  assert.equal(v.state.consent.canWrite, true);
  const result = v.client.decide(true);
  v.leave();
  assert.equal(await result, undefined);
  assert.equal(v.calls.length, 1);
  assert.equal(v.state.consent, null);
});
test('late authentication cannot replace a later login', async () => {
  let first = true;
  const login = deferred();
  const v = view({
    authenticate: () => {
      if (first) {
        first = false;
        return login.promise;
      }
      return { name: 'B' };
    },
  });
  const old = v.client.open();
  await v.client.open();
  login.resolve({ name: 'A' });
  await old;
  assert.equal(v.state.account, 'B');
  assert.equal(v.calls.length, 1);
});
test('an ignored abort cannot reveal a secret after logout', async () => {
  let invalidate;
  const sent = deferred(),
    response = deferred();
  const v = view({
    watch: (_, end) => {
      invalidate = end;
    },
    fetch: async (_, init) => {
      if (!init.body) return Response.json(data);
      sent.resolve();
      return response.promise;
    },
  });
  await v.client.open();
  const issue = v.client.withIssuer((issuer) => issuer.issue({ ...defaults, label: 'A' }));
  await sent.promise;
  invalidate();
  response.resolve(Response.json({ secret: 'late' }));
  await issue;
  assert.equal(v.state.signedOut, true);
  assert.ok(!('secret' in v.state));
  assert.equal(v.state.busy, false);
});
test('clipboard feedback follows only the latest visible value', async () => {
  const pending = deferred();
  const v = view({ writeClipboard: (value) => (value === 'once' ? pending.promise : Promise.resolve()) });
  await v.client.open();
  await v.client.copyUrl();
  assert.equal(v.state.copied, 'url');
  let copy;
  await v.client.withIssuer(async (issuer) => {
    await issuer.issue({ ...defaults, label: 'A' });
    copy = issuer.copy();
  });
  pending.resolve();
  await copy;
  assert.equal(v.state.copied, null);
});

test('a failed list refresh preserves the issued secret and blocks a second issue', async () => {
  let calls = 0,
    issues = 0;
  const v = view({
    fetch: async (_, init) => {
      if (init.body) {
        issues++;
        return Response.json({ secret: 'one' });
      }
      if (++calls === 1) return Response.json(data);
      throw new Error('connection lost');
    },
  });
  await v.client.open();
  await v.client.withIssuer(async (issuer) => {
    let dialog;
    issuer.subscribe((value) => (dialog = value));
    await issuer.issue({ ...defaults, label: 'A' });
    assert.equal(calls, 1);
    assert.equal(dialog.secret, 'one');
    await issuer.issue({ ...defaults, label: 'A' });
    assert.equal(issues, 1);
  });
  assert.equal(v.state.failed, true);
  assert.ok(!('secret' in v.state));
});

test('an issuer still opening on logout cannot observe a later login or issue a token', async () => {
  const v = view();
  await v.client.open();
  const delayed = deferred();
  const previous = [];
  const old = v.client.withIssuer(async (issuer) => {
    await delayed.promise;
    issuer.subscribe((value) => previous.push(value));
    await issuer.issue({ ...defaults, label: 'stale' });
    assert.equal(issuer.canDismiss(false), true);
  });
  await v.client.open();
  await v.client.withIssuer(async (issuer) => {
    let dialog;
    issuer.subscribe((value) => (dialog = value));
    await issuer.issue({ ...defaults, label: 'current' });
    delayed.resolve();
    await old;
    assert.equal(dialog.secret, 'once');
    assert.deepEqual(previous, [null]);
  });
  assert.deepEqual(
    v.calls.filter(Boolean).map((call) => call.label),
    ['current'],
  );
});

test('a delayed login notification cannot expose a secret to a new subscriber', async () => {
  const v = view();
  await v.client.open();
  await v.client.withIssuer(async (issuer) => {
    let original;
    issuer.subscribe((s) => (original = s));
    await issuer.issue({ ...defaults, label: 'A' });
    assert.ok(original.secret);
    v.leave();
    const seen = [];
    issuer.subscribe((s) => seen.push(s));
    assert.deepEqual(seen, [null]);
    assert.equal(original, null);
    assert.equal(v.state.signedOut, true);
  });
});

test('a lost issue response seals the dialog and refreshes once after dismissal', async () => {
  let sent = 0,
    gets = 0;
  const v = view({
    fetch: async (_, init) => {
      if (init.body) {
        sent++;
        throw Error('reply lost');
      }
      gets++;
      return Response.json(data);
    },
  });
  await v.client.open();
  await v.client.withIssuer(async (issuer) => {
    let dialog;
    issuer.subscribe((s) => (dialog = s));
    await issuer.issue({ ...defaults, label: 'A' });
    assert.equal(dialog.uncertain, true);
    assert.equal(issuer.canDismiss(false), true);
    await issuer.issue({ ...defaults, label: 'B' });
    assert.equal(sent, 1);
    assert.equal(gets, 1);
  });
  assert.equal(gets, 2);
});

test('retry initial list failure and preserve stale-list warning across clipboard success', async () => {
  let gets = 0;
  const v = view({
    writeClipboard: async () => {},
    fetch: async () => {
      if (++gets !== 2) throw Error('offline');
      return Response.json(data);
    },
  });
  await v.client.open();
  assert.equal(v.state.failed, true);
  await v.client.refresh();
  assert.equal(v.state.failed, false);
  await v.client.refresh();
  await v.client.copyUrl();
  assert.equal(v.state.copied, 'url');
  assert.equal(v.state.failed, true);
});

test('preflight failures and definitive denials keep the form editable', async () => {
  let headers = 0,
    posts = 0;
  const v = view({
    headers: async () => {
      if (++headers === 2) throw Error('session refresh failed');
      return {};
    },
    fetch: async (_, init) => {
      if (!init.body) return Response.json(data);
      if (++posts === 1) return new Response(null, { status: 403 });
      return Response.json({ secret: 'issued' });
    },
  });
  await v.client.open();
  await v.client.withIssuer(async (issuer) => {
    let dialog;
    issuer.subscribe((s) => (dialog = s));
    for (const count of [0, 1]) {
      await issuer.issue({ ...defaults, label: 'test' });
      assert.equal(posts, count);
      assert.equal(dialog.failed, true);
      assert.equal(dialog.uncertain, false);
    }
    await issuer.issue({ ...defaults, label: 'test' });
    assert.equal(dialog.secret, 'issued');
  });
});

test('closing cancels a pending request without AbortSignal.any', async () => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  const started = deferred();
  try {
    Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true });
    const v = view({
      fetch: async (_, init) => {
        started.resolve(init.signal);
        return new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(Error('closed'))),
        );
      },
    });
    const open = v.client.open();
    const signal = await started.promise;
    v.client.close();
    assert.equal(signal.aborted, true);
    await open;
    assert.equal(v.state.failed, false);
  } finally {
    if (original) Object.defineProperty(AbortSignal, 'any', original);
    else delete AbortSignal.any;
  }
});

test('workspace selects fractional days and a default without changing OAuth or the standard policy', () => {
  const access = ['tokens.issue', 'workspace.read'];
  const durations = { days: [0.5, 1, 7], defaultDays: 7 };
  const options = tokenOptions(access, true, durations);
  assert.deepEqual(options.lifetimes, [0.5, 1, 7, 'never']);
  assert.equal(options.defaults.lifetime, 7);
  assert.deepEqual(tokenOptions(access, false, durations).lifetimes, durations.days);
  assert.throws(() => tokenOptions(access, true, { ...durations, defaultDays: 90 }));
  for (const days of [0, -1, 0.000000001, 100_000_000, Infinity]) {
    assert.throws(() => tokenOptions(access, true, { ...durations, days: [days, 7] }), TypeError);
  }
});

test('the management view shows last use only for the matching personal token', async () => {
  const v = view({
    fetch: async () => Response.json({
      ...data,
      tokens: [{ ...data.tokens[0], expiresAt: 2000, lastUsedAt: 1000 }],
    }),
  });
  await v.client.open();
  const { items } = v.state.connections;
  const token = items.find(item => item.kind === 'token');
  assert.equal(token.expiresAt, 2000);
  assert.equal(token.lastUsedAt, 1000);
  assert.equal('lastUsedAt' in items.find(item => item.kind === 'grant'), false);
});
