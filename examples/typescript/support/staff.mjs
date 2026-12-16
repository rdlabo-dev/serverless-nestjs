import { inventory } from './inventory.mjs';
import { Permission, permissions, tools } from './staff-tools.mjs';
import { localAuth, principal } from './local-auth.mjs';
import { skuProvider, formatStock } from './local-provider.mjs';

export const auth = localAuth(permissions, async ({ tenantId, userId, scopeId }) => {
  if (tenantId !== 'shop' || userId !== 'alice' || scopeId !== null) return null;
  return { context: { inventory }, permissions: [Permission.Read, Permission.Issue], accessVersion: '1' };
});

export { principal, tools, Permission };

export function offlineRead(name) {
  if (!Object.hasOwn(tools, name)) throw new Error('Unknown read: ' + name);
  const format = name === 'stock' ? formatStock : (value) => typeof value === 'string' ? value : JSON.stringify(value);
  return { provider: skuProvider(name, format), format };
}
