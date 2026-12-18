import { record } from '../json.js';
import type { ToolCall } from './call.js';
export type { ToolCall } from './call.js';

export type ToolStatus =
  | 'completed'
  | 'confirmation_required'
  | 'proposed'
  | 'rejected'
  | 'failed'
  | 'cancelled'
  | 'max_steps'
  | 'budget_exceeded';
// Propagate a lossy parse through the same clarification path as undeclared keys.
export const lostTargets = new WeakSet<ToolCall>();
export const toolOutcomes = new WeakMap<
  ToolCall,
  {
    end(status: ToolStatus, receipt?: string): void;
    interrupts?: boolean;
    requireApproval?: boolean;
    reviewPreview?: import('./confirmation.js').ExecutionConfig['reviewPreview'];
    reauthorize?: () => Promise<void>;
  }
>();

// Only a dispatch-local copy can carry parsed arguments between validation,
// review and execution. Direct execute() callers must still pass validation.
type Anchor = Required<import('./calendar.js').CalendarOptions>;
export const callCalendar = (call: ToolCall) => prepared.get(call)?.calendar;
const prepared = new WeakMap<ToolCall, { parser?: object; value?: unknown; agentInput?: unknown; calendar?: Anchor }>();

export function dispatchCall(
  source: ToolCall,
  origin: 'agent' | 'standalone' = 'standalone',
  calendar?: Anchor,
): ToolCall {
  const call = { ...source };
  prepared.set(call, origin === 'agent' ? { agentInput: call.args, calendar } : { calendar });
  return call;
}

export function acceptArguments(call: ToolCall, parser: object, value: unknown) {
  if (prepared.has(call)) {
    call.args = value;
    Object.assign(prepared.get(call)!, { parser, value });
  }
  return true;
}

// Preserve the native value in the parser cache. Detach its public JSON
// representation before the handler can change evidence or replay keys.
export function snapshotArguments(call: ToolCall) {
  if (agentInput(call) !== undefined) call.args = JSON.parse(JSON.stringify(call.args));
}

// Use only descriptions of supplied fields from the model-facing schema.
export function reviewParameters(schema: object, call: ToolCall) {
  const input = agentInput(call);
  const { args } = call;
  if (!('properties' in schema) || !record(schema.properties) || !record(input) || !record(args)) return;
  const parameters: Record<string, string> = Object.create(null);
  for (const name of Object.keys(args)) {
    // A transformed value may use different units, and defaults were not proposed.
    const field = schema.properties[name];
    if (!record(field) || typeof field.description !== 'string' || !Object.hasOwn(input, name)) continue;
    if (canonicalJson(input[name]) === canonicalJson(args[name])) parameters[name] = field.description;
  }
  if (Object.keys(parameters).length) return { parameters };
}

export function agentInput(call: ToolCall) {
  return prepared.get(call)?.agentInput;
}
export function parsedArguments<T>(call: ToolCall, parser: object) {
  const entry = prepared.get(call);
  if (entry?.parser === parser) return { success: true as const, data: entry.value as T };
}

// Provider call IDs and JSON object key order are not corrections.
export function signature(call: ToolCall) {
  return canonicalJson([call.name, call.args]);
}

export function canonicalJson(input: unknown) {
  return JSON.stringify(input, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, value[key]]),
        )
      : value,
  );
}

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
