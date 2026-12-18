import { policy } from './wasm.js';

/** Decide against one verified snapshot. Names and credential data stay in the host. */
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
  const core = policy();
  core.grant_begin();
  const ids = new Map<string, number>();
  const id = (name: string) => {
    let value = ids.get(name);
    if (value === undefined) {
      value = ids.size + 1;
      ids.set(name, value);
    }
    return value;
  };
  for (const name of input.current) core.current_permission(id(name));
  for (const name of input.scopes) core.granted_scope(id(name));
  for (const name of input.requested ?? []) core.requested_scope(id(name));
  const parent = input.delegation;
  const issue = id('tokens.issue');
  if (parent) {
    for (const name of parent.active) core.active_scope(id(name));
    for (const name of parent.required) core.required_scope(id(name));
  }
  return {
    permissions: input.current.filter(name => core.permits(id(name))),
    allowsRequested: Boolean(core.allows_requested()),
    canIssue: Boolean(core.can_issue(issue)),
    canDelegate:
      !!parent &&
      Number.isSafeInteger(parent.expiresAt) &&
      Number.isSafeInteger(parent.parentExpiresAt) &&
      Boolean(core.can_delegate(issue, Date.now(), parent.expiresAt, parent.parentExpiresAt)),
  };
}
