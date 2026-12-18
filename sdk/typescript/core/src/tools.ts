import { z } from 'zod';
import { cursorDescription, cursorLimit } from './tools/result-page.js';

export { guardReads, type GuardedReads, previewReadOf as previewOf } from './tools/registry.js';
export { bindTools } from './tools/binding.js';
export type { ActionProjection } from './tools/declaration.js';
export { nextCalendarDay, formatDate, includesLocalTime } from './tools/calendar.js';
export { currentSelection, previousRead } from './tools/builtins.js';
export { approvedAction } from './tools/receipt.js';
export { pageToolResult } from './tools/result-page.js';
export const pageCursor = z.string().max(cursorLimit).nullish().describe(cursorDescription);
