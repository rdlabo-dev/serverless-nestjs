import { tokenIssueScope } from '@agent-inside/core';
import { inventory } from './inventory.mjs';
import { tools } from './staff-tools.mjs';
import { localAuth, principal } from './local-auth.mjs';
import { skuProvider, formatStock } from './local-provider.mjs';

export const Scope = { Read: 'inventory.read', Issue: tokenIssueScope };
export const context = { inventory, canReadInventory: true };
export const scope = [principal.tenantId, principal.userId];
export const auth = localAuth(
  async ({ tenantId, userId, scopeId }) => {
    if (tenantId !== 'shop' || userId !== 'alice' || scopeId !== null) return null;
    return {
      context,
      scopes: [Scope.Read, Scope.Issue],
      accessVersion: '1',
    };
  },
  (context, scopes) => ({ ...context, canReadInventory: context.canReadInventory && scopes.includes(Scope.Read) }),
);

export { tools };

export function offlineRead(name) {
  if (!Object.hasOwn(tools, name)) throw new Error('Unknown read: ' + name);
  const format = name === 'stock' ? formatStock : value => (typeof value === 'string' ? value : JSON.stringify(value));
  return { provider: skuProvider(name, format), format };
}
