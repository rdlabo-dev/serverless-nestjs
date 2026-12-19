import { z } from 'zod';
import { cursorDescription, cursorLimit } from './tools/result-page.js';

export { previewOf } from './tools/registry.js';
export { bindTools } from './tools/binding.js';
export type { ActionProjection } from './types/tool.js';
export { nextCalendarDay, formatDate, includesLocalTime } from './tools/calendar.js';
export { currentSelection, previousRead } from './tools/builtins.js';
export { approvedAction } from './tools/receipt.js';
export { pageToolResult } from './tools/result-page.js';
/** Optional Zod input for the opaque cursor returned by pageToolResult. */
export const pageCursor = z.string().max(cursorLimit).nullish().describe(cursorDescription);
