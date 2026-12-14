export const WorkspaceScope = {
  Read: 'workspace.read',
  Write: 'workspace.write',
  Issue: 'tokens.issue',
} as const;
export const workspacePolicy = Object.freeze({ tokenDays: 90, approvalMinutes: 5, labelLength: 80 });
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
/** Use a host-authenticated, non-caching transport. Never send a workspace bearer token here. */
export interface WorkspaceSession {
  request<T>(body?: object): Promise<T>;
}

export interface WorkspaceConnections {
  tokens: { id: string; label: string; expiresAt: number; scopes: string[] }[];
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

export function workspaceClient(session: WorkspaceSession) {
  const change = (action: string, id: string) => session.request<{ ok: true }>({ action, id });
  return {
    list: () => session.request<WorkspaceConnections>(),
    issue: (label: string, write = false) =>
      session.request<{ id: string; secret: string }>({ action: 'issue', label, write }),
    revokeToken: (id: string) => change('revokeToken', id),
    revokeGrant: (id: string) => change('revokeGrant', id),
    resolve: (id: string, approved: boolean) => change(approved ? 'approve' : 'decline', id),
    async consent(fragment: string) {
      const query = decodeURIComponent(fragment.slice(1));
      const details = await session.request<WorkspaceConsent>({ action: 'describe', query });
      return {
        ...details,
        async decide(approved: boolean) {
          const { redirectTo } = await session.request<{ redirectTo: string }>({
            action: approved ? 'allow' : 'deny',
            query,
          });
          return redirectTo;
        },
      };
    },
  };
}
