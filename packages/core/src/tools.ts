import { z } from 'zod';
import { cursorDescription, cursorLimit } from './tools/result-page.js';

export type { Confirmation } from './tools/confirmation.js';
export {
  tool,
  guardReads,
  definePermissions,
  bindTools,
  type PermissionCatalog,
  type PermissionedTool,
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
export { createToolCatalog, type CatalogAccess, type CatalogRequest, type CatalogTools, type ToolCatalog, type RegisterTool } from './tools/collection.js';
export { pageToolResult } from './tools/result-page.js';
export const pageCursor = z.string().max(cursorLimit).nullish().describe(cursorDescription);
