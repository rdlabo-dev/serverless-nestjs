// Structured replies and terminal operations without the AI SDK.
export type { ToolCall } from './types/tool.js';
export { ReplyTool } from './tools/replies.js';
export { modelHistory, mergeOutcomes, type Outcomes } from './routing/outcomes.js';
export { createReservationStore, type TokenHold } from './usage/reservations.js';
