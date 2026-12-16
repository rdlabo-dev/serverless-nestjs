export { defineRestrictions } from './restrictions.js';
import { createSession } from './workspace-session.js';
import { type TokenForm, type TokenOptions } from './workspace-policy.js';
export {
  WorkspaceScope,
  workspacePolicy,
  workspaceRoutes,
  type TokenForm,
  type TokenOptions,
  type TokenLifetime,
} from './workspace-policy.js';

interface Capabilities {
  restriction?: string;
  canWrite: boolean;
  canIssue: boolean;
}
export type WorkspaceConnection = Capabilities & { id: string; label: string; scopes: readonly string[] } & (
    { kind: 'grant' } | { kind: 'token'; expiresAt: number | null; lastUsedAt?: number }
  );
export interface WorkspaceApproval {
  id: string;
  client: string;
  name: string;
  description: string;
  input: unknown;
  expiresAt: number;
}
export interface WorkspaceConnections {
  choices?: unknown;
  endpoint: string;
  approvalMinutes: number;
  tokenOptions: TokenOptions | null;
  items: readonly WorkspaceConnection[];
  pending: readonly WorkspaceApproval[];
}
export interface WorkspaceConsent extends Capabilities {
  requestedScopes: readonly string[];
  choices?: unknown;
  clientId: string;
  clientName: string;
  redirectUri: string;
}
export interface WorkspaceState {
  account: string;
  signedOut: boolean;
  connections: WorkspaceConnections | null;
  consent: WorkspaceConsent | null;
  busy: boolean;
  failed: boolean;
  copied: 'url' | 'token' | null;
}
export interface WorkspaceClientOptions<User extends object> {
  url: string;
  authenticate(): Promise<User | null>;
  headers(user: User): Promise<HeadersInit>;
  isCurrent(user: User): boolean;
  /** Invalidate immediately on logout or account replacement. */
  watch(user: User, invalidate: () => void): () => void;
  account?(user: User): string;
  onChange(state: Readonly<WorkspaceState>): void;
  onClose?(): void;
  writeClipboard?(value: string): Promise<void>;
  fetch?: typeof fetch;
}
export type TokenIssueState = Readonly<
  Pick<WorkspaceState, 'account' | 'busy' | 'failed' | 'copied'> & { secret: string; uncertain: boolean }
>;
export interface TokenIssuer {
  /** Scoped to this dialog. Receives null when the session or dialog closes. */
  subscribe(listener: (state: TokenIssueState | null) => void): () => void;
  readonly options: TokenOptions;
  issue(form: TokenForm): Promise<void>;
  copy(): Promise<void>;
  canDismiss(done: boolean): boolean;
}
export interface WorkspaceClient {
  open(fragment?: string): Promise<void>;
  close(): void;
  refresh(): Promise<void>;
  decide(allow: boolean, restriction?: string): Promise<string | undefined>;
  copyUrl(): Promise<void>;
  withIssuer(show: (issuer: TokenIssuer) => Promise<unknown>): Promise<void>;
  revoke(connection: WorkspaceConnection): Promise<void>;
  approve(item: WorkspaceApproval): Promise<void>;
  decline(item: WorkspaceApproval): Promise<void>;
}
/** One active login per client. Reopening invalidates all pending work and previous UI handles. */
export function createWorkspaceClient<User extends object>(
  options: WorkspaceClientOptions<User>,
): WorkspaceClient {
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
