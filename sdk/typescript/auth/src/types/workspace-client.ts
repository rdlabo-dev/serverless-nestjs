import type { TokenForm, TokenOptions } from '../workspace-policy.js';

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
