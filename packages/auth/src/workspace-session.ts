import type {
  WorkspaceConsent,
  WorkspaceConnections,
  WorkspaceClientOptions,
  WorkspaceConnection,
  WorkspaceApproval,
  WorkspaceState,
  TokenIssuer,
  TokenIssueState,
} from './client.js';
import { validToken, WorkspaceScope } from './workspace-policy.js';
interface ListResponse extends Omit<WorkspaceConnections, 'items'> {
  grants: { id: string; clientId: string; scope: string[] }[];
  tokens: { id: string; label: string; expiresAt: number | null; scopes: string[] }[];
}
function capabilities(scopes: string[]) {
  return { canWrite: scopes.includes(WorkspaceScope.Write), canIssue: scopes.includes(WorkspaceScope.Issue) };
}
function connections({
  endpoint,
  approvalMinutes,
  tokenOptions,
  grants,
  tokens,
  pending,
}: ListResponse): WorkspaceConnections {
  return {
    endpoint,
    approvalMinutes,
    tokenOptions,
    pending,
    items: [
      ...grants.map(({ id, clientId, scope }) => ({
        kind: 'grant' as const,
        id,
        label: clientId,
        ...capabilities(scope),
      })),
      ...tokens.map(({ id, label, expiresAt, scopes }) => ({
        kind: 'token' as const,
        id,
        label,
        expiresAt,
        ...capabilities(scopes),
      })),
    ],
  };
}
const empty: WorkspaceState = {
  account: '',
  signedOut: false,
  connections: null,
  consent: null,
  busy: false,
  failed: false,
  copied: null,
};

export function createSession<User extends object>(options: WorkspaceClientOptions<User>) {
  const controller = new AbortController();
  const { signal } = controller;
  let state = empty;
  let user: User | null = null;
  let unsubscribe: (() => void) | undefined;
  let query = '';
  let attempt = 0;
  let issuing: ReturnType<typeof tokenView> | undefined;
  function publish(change: Partial<WorkspaceState>) {
    if (signal.aborted) return;
    state = Object.freeze({ ...state, ...change });
    issuing?.publish(state);
    options.onChange(state);
  }
  function close(signedOut = false) {
    if (signal.aborted) return;
    controller.abort();
    issuing?.close();
    issuing = undefined;
    unsubscribe?.();
    user = null;
    query = '';
    state = { ...empty, signedOut };
    options.onChange(state);
    options.onClose?.();
  }
  function current() {
    if (signal.aborted) return false;
    if (user && options.isCurrent(user)) return true;
    close(true);
    return false;
  }
  async function request<T>(body?: object): Promise<T> {
    if (!user || !current()) throw new Error('Session changed');
    const headers = new Headers(await options.headers(user));
    headers.set('content-type', 'application/json');
    if (!current()) throw new Error('Session changed');
    const init: RequestInit & { cache: 'no-store' } = {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    };
    const response = await (options.fetch ?? fetch)(options.url, init);
    if (!response.ok) throw new Error('Workspace request failed');
    const result = await response.json();
    if (!current()) throw new Error('Session changed');
    return result as T;
  }
  async function perform<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (state.busy || !current()) return;
    attempt++;
    publish({ busy: true, failed: false, copied: null });
    try {
      const result = await work();
      if (current()) return result;
    } catch {
      if (current()) publish({ failed: true });
    } finally {
      publish({ busy: false });
    }
  }
  async function refresh() {
    const result = await request<ListResponse>();
    if (current()) publish({ connections: connections(result) });
  }
  async function mutate(action: 'approve' | 'decline' | 'revokeToken' | 'revokeGrant', id: string) {
    if (issuing) return;
    await perform(async () => {
      await request({ action, id });
      await refresh();
    });
  }
  async function copy(kind: 'url' | 'token') {
    const value = kind === 'url' ? state.connections?.endpoint : issuing?.secret;
    if (!value || !current()) return;
    const id = ++attempt;
    publish({ copied: null, failed: false });
    try {
      if (!options.writeClipboard) throw new Error('Clipboard unavailable');
      await options.writeClipboard(value);
      if (id === attempt && current()) publish({ copied: kind });
    } catch {
      if (id === attempt && current()) publish({ failed: true });
    }
  }
  return {
    close,
    async open(fragment: string) {
      publish({ busy: true });
      try {
        const browser = globalThis as { window?: { self: unknown; top: unknown } };
        if (browser.window && browser.window.self !== browser.window.top)
          throw new Error('Embedded login is not allowed');
        const account = await options.authenticate();
        if (signal.aborted) return;
        user = account;
        if (!account || !current()) {
          close(true);
          return;
        }
        unsubscribe = options.watch?.(account, () => close(true));
        if (signal.aborted) {
          unsubscribe?.();
          return;
        }
        publish({ account: options.account?.(account) ?? '' });
        if (!fragment) return await refresh();
        query = decodeURIComponent(fragment.slice(1));
        const { clientName, clientId, redirectUri, scope } = await request<
          Omit<WorkspaceConsent, 'canIssue' | 'canWrite'> & { scope: string[] }
        >({ action: 'describe', query });
        if (current()) publish({ consent: { clientName, clientId, redirectUri, ...capabilities(scope) } });
      } catch {
        publish({ failed: true });
      } finally {
        publish({ busy: false });
      }
    },
    async refresh() {
      if (!issuing && state.connections) await perform(refresh);
    },
    async decide(allow: boolean) {
      if (!query || !state.consent) return;
      return perform(async () => {
        const { redirectTo } = await request<{ redirectTo: string }>({
          action: allow ? 'allow' : 'deny',
          query,
        });
        query = '';
        return redirectTo;
      });
    },
    copyUrl: () => copy('url'),
    async withIssuer(show: (issuer: TokenIssuer) => Promise<unknown>) {
      const policy = state.connections?.tokenOptions;
      if (!policy || issuing || state.busy || !current()) return;
      const view = tokenView();
      issuing = view;
      try {
        await show({
          options: policy,
          subscribe(listener) {
            return view.subscribe(listener, state);
          },
          canDismiss: (done) => issuing !== view || (!state.busy && (!view.secret || done)),
          async copy() {
            if (issuing === view) await copy('token');
          },
          async issue(form) {
            if (issuing !== view || view.secret || !current()) return;
            const input = { ...policy.defaults, ...form };
            await perform(async () => {
              if (!validToken(input, policy) || (input.write && !policy.canWrite))
                throw new Error('Invalid token request');
              const { secret } = await request<{ secret: string }>({
                action: 'issue',
                label: input.label.trim(),
                write: input.write,
                lifetime: input.lifetime,
              });
              if (issuing !== view || !current()) return;
              view.secret = secret;
              view.publish(state);
              await refresh();
            });
          },
        });
      } finally {
        view.close();
        issuing = undefined;
        attempt++;
        publish({ copied: null });
      }
    },
    async revoke(item: WorkspaceConnection) {
      if (state.connections?.items.includes(item))
        await mutate(item.kind === 'token' ? 'revokeToken' : 'revokeGrant', item.id);
    },
    async resolve(item: WorkspaceApproval, approved: boolean) {
      if (state.connections?.pending.includes(item)) await mutate(approved ? 'approve' : 'decline', item.id);
    },
  };
}

// A previous modal may outlive its login. Never route secrets through the page store.
function tokenView() {
  const listeners = new Set<(value: TokenIssueState | null) => void>();
  let closed = false;
  return {
    secret: '',
    subscribe(listener: (value: TokenIssueState | null) => void, state: WorkspaceState) {
      if (closed) listener(null);
      else {
        listeners.add(listener);
        listener(this.snapshot(state));
      }
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot({ account, busy, failed, copied }: WorkspaceState): TokenIssueState {
      return Object.freeze({ account, busy, failed, copied, secret: this.secret });
    },
    publish(state: WorkspaceState) {
      for (const listener of listeners) listener(this.snapshot(state));
    },
    close() {
      closed = true;
      this.secret = '';
      for (const listener of listeners) listener(null);
      listeners.clear();
    },
  };
}
