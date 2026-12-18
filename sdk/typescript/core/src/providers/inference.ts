import { record } from '../utils/json.js';
import type { ToolCall } from '../types/tool.js';
import type { Inference, ModelUsage } from '../types/provider.js';

// Copy only accounting fields. Provider payloads can contain private inputs and answers.
export function modelUsage({
  tokens,
  inputTokens,
  cachedInputTokens,
  outputTokens,
  cost,
  usageStatus,
}: ModelUsage): ModelUsage {
  return { tokens, inputTokens, cachedInputTokens, outputTokens, cost, usageStatus };
}

// Keep rejected calls available for field checks without adding them to history.
export const discardedCalls = new WeakMap<Inference, readonly ToolCall[]>();

export function rejectBatch(result: Inference, raw: readonly unknown[]) {
  const calls: ToolCall[] = [];
  for (const item of raw) {
    if (!record(item) || typeof item.name !== 'string' || typeof item.arguments !== 'string') continue;
    try {
      calls.push({ name: item.name, args: JSON.parse(item.arguments) });
    } catch {
      // A malformed sibling must not hide the other proposals.
    }
  }
  discardedCalls.set(result, calls);
  return result;
}
