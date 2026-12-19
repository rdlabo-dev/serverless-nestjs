import type { TokenForm, TokenOptions } from '../workspace-policy.js';

interface Capabilities {
  restriction?: string;
  canWrite: boolean;
  canIssue: boolean;
}
/** Describes an OAuth grant or personal token that the user can inspect or revoke. */
export type WorkspaceConnection = Capabilities & { id: string; label: string; scopes: readonly string[] } & (
    { kind: 'grant' } | { kind: 'token'; expiresAt: number | null; lastUsedAt?: number }
  );
/** Shows the requesting client, tool input and expiry for an action awaiting the user’s decision. */
export interface WorkspaceApproval {
  id: string;
  client: string;
  name: string;
  description: string;
  input: unknown;
  expiresAt: number;
}
/** Combines the MCP endpoint, linked clients, pending approvals and token settings for the current account. */
export interface WorkspaceConnections {
  choices?: unknown;
  endpoint: string;
  approvalMinutes: number;
  tokenOptions: TokenOptions | null;
  items: readonly WorkspaceConnection[];
  pending: readonly WorkspaceApproval[];
}
/** Identifies the OAuth client, redirect destination and requested access to display before consent. */
export interface WorkspaceConsent extends Capabilities {
  requestedScopes: readonly string[];
  choices?: unknown;
  clientId: string;
  clientName: string;
  redirectUri: string;
}
/** Provides the current workspace view for rendering. Token secrets are confined to the issuance dialog. */
export interface WorkspaceState {
  account: string;
  signedOut: boolean;
  connections: WorkspaceConnections | null;
  consent: WorkspaceConsent | null;
  busy: boolean;
  failed: boolean;
  copied: 'url' | 'token' | null;
}
/** Connects the workspace UI to the host’s login session, authenticated requests and state updates. */
export interface WorkspaceClientOptions<User extends object> {
  url: string;
  /** Return the signed-in user or null when signed out. */
  authenticate(): Promise<User | null>;
  /** Build request headers for this user. */
  headers(user: User): Promise<HeadersInit>;
  /** Check that the user still owns the active session. */
  isCurrent(user: User): boolean;
  /** Invalidate immediately on logout or account replacement. */
  watch(user: User, invalidate: () => void): () => void;
  /** Provide a display label for the signed-in account. */
  account?(user: User): string;
  /** Render the latest workspace state. */
  onChange(state: Readonly<WorkspaceState>): void;
  /** Notify the host when the workspace closes. */
  onClose?(): void;
  /** Copy a value using the host's clipboard. */
  writeClipboard?(value: string): Promise<void>;
  /** Supply a custom fetch implementation for workspace requests. */
  fetch?: typeof fetch;
}
/**
 * Tracks a single issuance dialog.
 * An uncertain result means the request may have succeeded without returning a secret.
 */
export type TokenIssueState = Readonly<
  Pick<WorkspaceState, 'account' | 'busy' | 'failed' | 'copied'> & { secret: string; uncertain: boolean }
>;
/**
 * Issues and copies a personal token within the current dialog.
 * Keep the dialog open until the user has saved the secret.
 */
export interface TokenIssuer {
  /** Scoped to this dialog. Receives null when the session or dialog closes. */
  subscribe(listener: (state: TokenIssueState | null) => void): () => void;
  readonly options: TokenOptions;
  /** Create a personal token from the submitted form. */
  issue(form: TokenForm): Promise<void>;
  /** Copy the newly issued token to the clipboard. */
  copy(): Promise<void>;
  /** Check whether the token dialog can be dismissed. */
  canDismiss(done: boolean): boolean;
}
/** Manages consent, connections and pending actions for one active workspace session. */
export interface WorkspaceClient {
  /** Open the workspace with an optional authorization fragment. */
  open(fragment?: string): Promise<void>;
  /** Close the workspace and stop watching the session. */
  close(): void;
  /** Reload the current workspace. */
  refresh(): Promise<void>;
  /** Accept or reject the authorization request and return the redirect when available. */
  decide(allow: boolean, restriction?: string): Promise<string | undefined>;
  /** Copy the connection URL. */
  copyUrl(): Promise<void>;
  /** Present the token issuer for the lifetime of the callback. */
  withIssuer(show: (issuer: TokenIssuer) => Promise<unknown>): Promise<void>;
  /** Revoke the selected connection. */
  revoke(connection: WorkspaceConnection): Promise<void>;
  /** Approve the pending request. */
  approve(item: WorkspaceApproval): Promise<void>;
  /** Decline the pending request. */
  decline(item: WorkspaceApproval): Promise<void>;
}
