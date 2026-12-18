export { defineRestrictions } from './restrictions.js';
import { createSession } from './workspace-session.js';
import type { WorkspaceClient, WorkspaceClientOptions } from './types/workspace-client.js';
export {
  WorkspaceScope,
  workspacePolicy,
  workspaceRoutes,
  type TokenForm,
  type TokenOptions,
  type TokenLifetime,
} from './workspace-policy.js';

export type {
  WorkspaceConnection,
  WorkspaceApproval,
  WorkspaceConnections,
  WorkspaceConsent,
  WorkspaceState,
  WorkspaceClientOptions,
  TokenIssueState,
  TokenIssuer,
  WorkspaceClient,
} from './types/workspace-client.js';

/** One active login per client. Reopening invalidates all pending work and previous UI handles. */
export function createWorkspaceClient<User extends object>(options: WorkspaceClientOptions<User>): WorkspaceClient {
  let active: ReturnType<typeof createSession<User>> | undefined;
  function close() {
    const previous = active;
    active = undefined;
    previous?.close();
  }
  return {
    async open(fragment = '') {
      close();
      active = createSession(options);
      await active.open(fragment);
    },
    close,
    async refresh() {
      await active?.refresh();
    },
    async decide(allow, restriction) {
      const session = active;
      const url = await session?.decide(allow, restriction);
      return active === session ? url : undefined;
    },
    async copyUrl() {
      await active?.copyUrl();
    },
    async withIssuer(show) {
      await active?.withIssuer(show);
    },
    async revoke(item) {
      await active?.revoke(item);
    },
    async approve(item) {
      await active?.resolve(item, true);
    },
    async decline(item) {
      await active?.resolve(item, false);
    },
  };
}
