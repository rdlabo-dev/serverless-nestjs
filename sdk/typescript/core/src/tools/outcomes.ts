import type { ToolCall } from '../types/tool.js';

export type ToolStatus =
  | 'completed'
  | 'confirmation_required'
  | 'proposed'
  | 'rejected'
  | 'failed'
  | 'cancelled'
  | 'max_steps'
  | 'budget_exceeded';
export const toolOutcomes = new WeakMap<
  ToolCall,
  {
    end(status: ToolStatus, receipt?: string): void;
    interrupts?: boolean;
    requireApproval?: boolean;
    reviewPreview?: import('../types/approval.js').ExecutionConfig['reviewPreview'];
    reauthorize?: () => Promise<void>;
  }
>();

// A promise can expose a buffer after a sibling has overwritten it. Object
// identity is available only in the JS host, before serialization.
type Batch = { seen: WeakMap<object, boolean>; error?: TypeError };
const outputs = new WeakMap<ToolCall, Batch>();

export function trackParallelReads(calls: ToolCall[]) {
  if (calls.length < 2) return;
  const batch: Batch = { seen: new WeakMap() };
  for (const call of calls) outputs.set(call, batch);
  return batch;
}

export function checkReadOutput(call: ToolCall, value: unknown, asynchronous: boolean) {
  const batch = outputs.get(call);
  if (!batch || !value || typeof value !== 'object') return;
  const { seen } = batch;
  const priorAsync = seen.get(value);
  if (priorAsync !== undefined && (priorAsync || asynchronous)) {
    batch.error = new TypeError('Return separate objects for parallel reads. Copy shared buffers before resolving.');
    throw batch.error;
  }
  seen.set(value, asynchronous);
}
