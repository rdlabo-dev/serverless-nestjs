import type { ModelMessage } from 'ai';
import type { ToolCall } from '../../tools/call.js';
import type { BoundOptions } from '../../tools/declaration.js';
import type { PortableRead } from '../../tools/registry.js';

// Internal model state for a single inference step.
export interface ModelContext {
  context?: object;
  messages: ModelMessage[];
  abortSignal?: AbortSignal;
}

// Bound session operation. Entries without execution are offer-only.
export interface AssistantTool extends BoundOptions {
  name: string;
  description: string;
  parameters: object;
  strict?: boolean;
  validate?(call: ToolCall): boolean | Promise<boolean>;
  execute?(call: ToolCall, context: ModelContext): Promise<unknown>;
  // Project the raw result into the facts future inference needs — what the
  // reply actually presented. Without it the whole result is retained.
  retain?(result: unknown): unknown;
  // App-only data kept on the entry — never rendered into model input.
  references?(result: unknown): unknown;
}

// Session history projections for a public read.
export interface AssistantToolSpec extends BoundOptions {
  tool: PortableRead<object, unknown, false>;
  retain?(result: unknown): unknown;
  references?(result: unknown): unknown;
}
