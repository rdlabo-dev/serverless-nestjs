export { createToolCatalog, type ToolCatalog, type ToolRegistration } from './tools/permissions.js';
import { z } from 'zod';
import { previewReadOf, type PortableAction, type PortableRead } from './tools/registry.js';
import type { ToolPreview } from './tools/preview.js';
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

/** Derive a read only where the preview display is safe to disclose. */
export function previewOf<C extends object>(action: PortableAction<C>): PortableRead<C, Omit<ToolPreview, 'revision'>, false> {
  // inspectAction already validates and snapshots the display. The wire
  // schema describes that snapshot without parsing it a second time.
  const displaySchema = z.strictObject({
    summary: z.string(),
    changes: z.record(z.string(), z.union([
      z.strictObject({ before: z.unknown(), after: z.unknown().optional() }),
      z.strictObject({ after: z.unknown() }),
    ])),
    warnings: z.array(z.string()).optional(),
  });
  return previewReadOf(action, displaySchema);
}
