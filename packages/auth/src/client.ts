export const WorkspaceScope = {
  Read: 'workspace.read',
  Write: 'workspace.write',
  Issue: 'tokens.issue',
} as const;
export const workspacePolicy = Object.freeze({
  tokenDays: 90 as const,
  tokenLifetimes: Object.freeze([7, 30, 90, 'never'] as const),
  approvalMinutes: 5,
  labelLength: 80,
});
export function workspaceRoutes(resource: string) {
  const path = new URL(resource).pathname;
  return {
    authorize: '/oauth/authorize',
    token: '/oauth/token',
    register: '/oauth/register',
    resource: path,
    issue: path + '/tokens',
    serverMetadata: '/.well-known/oauth-authorization-server',
    resourceMetadata: '/.well-known/oauth-protected-resource' + path,
  };
}
export interface WorkspaceConnections {
  tokens: { id: string; label: string; expiresAt: number | null; scopes: string[] }[];
  grants: { id: string; clientId: string; scope: string[] }[];
  pending: {
    id: string;
    client: string;
    name: string;
    input: unknown;
    description: string;
    expiresAt: number;
  }[];
}

export interface WorkspaceConsent {
  clientId: string;
  clientName: string;
  redirectUri: string;
  scope: string[];
}

export type WorkspaceChange = 'revokeToken' | 'revokeGrant' | 'approve' | 'decline';
export interface WorkspaceState {
  connections: WorkspaceConnections | null;
  consent: WorkspaceConsent | null;
  secret: string;
  busy: boolean;
  failed: boolean;
}
export interface WorkspaceSession {
  url: string;
  headers(): Promise<HeadersInit>;
  isCurrent(): boolean;
  onChange(state: Readonly<WorkspaceState>): void;
  fetch?: typeof fetch;
}

/** One management view for a single signed-in user. Close on leave or sign-out. */
export function workspaceClient(session: WorkspaceSession) {
  const controller = new AbortController();
  const { signal } = controller;
  const initial: WorkspaceState = {
    connections: null,
    consent: null,
    secret: '',
    busy: false,
    failed: false,
  };
  let state = initial;
  let query = '';
  function publish(change: Partial<WorkspaceState>) {
    state = Object.freeze({ ...state, ...change });
    session.onChange(state);
  }
  function close() {
    if (signal.aborted) return;
    controller.abort();
    query = '';
    publish(initial);
  }
  function check() {
    if (signal.aborted || !session.isCurrent()) {
      close();
      throw new Error('Session changed');
    }
  }
  async function request<T>(body?: object): Promise<T> {
    check();
    const headers = new Headers(await session.headers());
    headers.set('content-type', 'application/json');
    check();
    const init: RequestInit & { cache: 'no-store' } = {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    };
    const response = await (session.fetch ?? fetch)(session.url, init);
    if (!response.ok) throw new Error('Workspace request failed');
    const data = await response.json();
    check();
    return data as T;
  }
  async function perform<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (signal.aborted || state.busy) return;
    publish({ busy: true, failed: false, secret: '' });
    try {
      check();
      const result = await work();
      check();
      return result;
    } catch {
      if (!signal.aborted && session.isCurrent()) publish({ failed: true });
      else close();
    } finally {
      if (!signal.aborted) publish({ busy: false });
    }
  }
  async function refresh() {
    const connections = await request<WorkspaceConnections>();
    check();
    publish({ connections });
  }
  return {
    close,
    hide() {
      if (!signal.aborted) publish({ secret: '' });
    },
    open(fragment = '') {
      return perform(async () => {
        query = '';
        publish({ consent: null, connections: null });
        if (!fragment) return refresh();
        const candidate = decodeURIComponent(fragment.slice(1));
        const consent = await request<WorkspaceConsent>({ action: 'describe', query: candidate });
        check();
        query = candidate;
        publish({ consent });
      });
    },
    decide(allow: boolean) {
      return perform(async () => {
        if (!query || !state.consent) throw new Error('Missing consent');
        const result = await request<{ redirectTo: string }>({ action: allow ? 'allow' : 'deny', query });
        query = '';
        return result.redirectTo;
      });
    },
    issue(
      label: string,
      write = false,
      lifetime: (typeof workspacePolicy.tokenLifetimes)[number] = workspacePolicy.tokenDays,
    ) {
      return perform(async () => {
        const token = await request<{ secret: string }>({
          action: 'issue',
          label: label.trim(),
          write,
          lifetime,
        });
        check();
        publish({ secret: token.secret });
        await refresh();
      });
    },
    update(...change: [] | [WorkspaceChange, string]) {
      return perform(async () => {
        if (change.length) await request({ action: change[0], id: change[1] });
        await refresh();
      });
    },
  };
}
