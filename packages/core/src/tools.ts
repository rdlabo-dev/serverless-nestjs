export { createToolCatalog, type ToolCatalog, type ToolRegistration } from './tools/permissions.js';
import { z } from 'zod';
import { cursorDescription, cursorLimit } from './tools/result-page.js';

export type { ToolPreview, ApprovalRequirement } from './tools/preview.js';
export {
  tool,
  guardReads,
  definePermissions,
  bindTools,
  type PermissionCatalog,
  type PortableRead,
  type GuardedReads,
  type PortableAction,
  type PortableTools,
  type ToolServices,
  type ToolOperation,
} from './tools/registry.js';
export { ToolKind } from './tools/define.js';
export type { ActionContext, ToolContext, ActionProjection } from './tools/terminal.js';
export { nextCalendarDay, formatDate, includesLocalTime, type CalendarOptions } from './tools/calendar.js';
export { currentSelection, previousRead } from './tools/builtins.js';
export { approvedAction } from './tools/receipt.js';
export { pageToolResult } from './tools/result-page.js';
export const pageCursor = z.string().max(cursorLimit).nullish().describe(cursorDescription);
export type { CatalogAccess, CatalogOptions, CatalogRequest, CatalogTools, ScopedCatalog } from './tools/collection.js';
export { previewReadOf as previewOf } from './tools/registry.js';
