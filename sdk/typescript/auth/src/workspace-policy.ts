import type { tokenIssueScope } from '@agent-inside/core/access';
import { resourceRoutes } from './resource-routes.js';

/** Names the standard workspace scopes for reading, writing and issuing tokens. */
export const WorkspaceScope = {
  Read: 'workspace.read',
  Write: 'workspace.write',
  Issue: 'tokens.issue' satisfies typeof tokenIssueScope,
} as const;
/**
 * Provides workspace defaults.
 * Use the current connection settings to determine which token lifetimes are available.
 */
export const workspacePolicy = Object.freeze({
  tokenDays: 90 as const,
  tokenLifetimes: Object.freeze([7, 30, 90, 'never'] as const),
  approvalMinutes: 5,
  labelLength: 80,
});
/** Returns the OAuth, discovery and token issuance paths for a workspace resource URL. */
export function workspaceRoutes(resource: string) {
  const routes = resourceRoutes(new URL(resource));
  return {
    authorize: '/oauth/authorize',
    token: '/oauth/token',
    register: '/oauth/register',
    resource: routes.resource,
    issue: routes.issue,
    serverMetadata: '/.well-known/oauth-authorization-server',
    resourceMetadata: routes.resourceMetadata,
  };
}

/** Durations in days. Half a day represents twelve hours. */
type TokenLifetime = number | 'never';
export interface TokenDurations {
  readonly days: readonly number[];
  readonly defaultDays: number;
}
/** Describes the label, lifetime and access requested for a new workspace token. */
export interface TokenForm {
  /** Complete requested scope set. When omitted, write selects the standard preset. */
  scopes?: readonly string[];
  restriction?: string;
  label: string;
  write: boolean;
  lifetime: TokenLifetime;
}
/** Lists the defaults, lifetime choices and limits for the current user’s token form. */
export interface TokenOptions {
  readonly lifetimes: readonly TokenLifetime[];
  readonly defaults: Readonly<TokenForm>;
  readonly labelLength: number;
  readonly canWrite: boolean;
}

export function tokenOptions(
  scopes: readonly string[],
  allowNonExpiringTokens = false,
  durations?: TokenDurations,
): TokenOptions | null {
  if (!scopes.includes(WorkspaceScope.Read) || !scopes.includes(WorkspaceScope.Issue)) return null;
  const days = durations?.days ?? workspacePolicy.tokenLifetimes.filter(value => value !== 'never');
  const lifetime = durations?.defaultDays ?? workspacePolicy.tokenDays;
  const now = Date.now();
  function validDays(value: number) {
    if (typeof value !== 'number' || value <= 0) return false;
    const ms = value * 86400000;
    return Number.isSafeInteger(ms) && Number.isFinite(new Date(now + ms).getTime());
  }
  if (!days.includes(lifetime) || !days.every(validDays)) throw new TypeError('Invalid workspace token durations');
  return {
    lifetimes: allowNonExpiringTokens === true ? [...days, 'never'] : days,
    defaults: { label: '', write: false, lifetime },
    labelLength: workspacePolicy.labelLength,
    canWrite: scopes.includes(WorkspaceScope.Write),
  };
}
export function validToken(
  input: Partial<Record<keyof TokenForm, unknown>>,
  options: TokenOptions,
): input is TokenForm {
  return (
    typeof input.label === 'string' &&
    !!input.label.trim() &&
    input.label.length <= options.labelLength &&
    typeof input.write === 'boolean' &&
    options.lifetimes.some(days => days === input.lifetime)
  );
}
