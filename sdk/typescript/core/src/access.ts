import { runtime } from './wasm.js';

/** Scope required to issue a personal token through delegation. */
export const tokenIssueScope = 'tokens.issue';

/** Intersect current access with credential scopes and check requested grants and delegation limits. */
export function scopeGrant(input: {
  current: readonly string[];
  scopes: readonly string[];
  requested?: readonly string[];
  delegation?: {
    active: readonly string[];
    required: readonly string[];
    expiresAt: number;
    parentExpiresAt: number;
  };
}) {
  const { core, id } = runtime();
  for (const name of input.current) core.current_permission(id(name));
  for (const name of input.scopes) core.granted_scope(id(name));
  for (const name of input.requested ?? []) core.requested_scope(id(name));
  const parent = input.delegation;
  const issue = id(tokenIssueScope);
  if (parent) {
    for (const name of parent.active) core.active_scope(id(name));
    for (const name of parent.required) core.required_scope(id(name));
  }
  return {
    scopes: input.current.filter(name => core.permits(id(name))),
    allowsRequested: Boolean(core.allows_requested()),
    canIssue: Boolean(core.can_issue(issue)),
    canDelegate:
      !!parent &&
      Number.isSafeInteger(parent.expiresAt) &&
      Number.isSafeInteger(parent.parentExpiresAt) &&
      Boolean(core.can_delegate(issue, Date.now(), parent.expiresAt, parent.parentExpiresAt)),
  };
}
