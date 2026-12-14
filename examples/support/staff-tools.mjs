import { definePermissions } from '@agent-inside/core/tools';
import { lookup } from './inventory.mjs';

export const Permission = { Read: 'inventory.read', Issue: 'tokens.issue' };
export const permissions = definePermissions(Permission);
export const tools = {
  stock: permissions.tool({ ...lookup, permissions: [Permission.Read] }),
};
