// The call a tool may execute: name and validated arguments, with the
// provider call id when one was issued.
export interface ToolCall {
  name: string;
  args: unknown;
  id?: string;
  // Adapters mark a call the provider's own validation rejected; the loop
  // records it as 'invalid' output and never executes it.
  invalid?: boolean;
  // A call the provider already executed server-side; the loop records its
  // output and never runs the local tool again. `result` carries the
  // provider's own output when the adapter captured one; `error` carries a
  // provider-side failure (AI SDK reports those as `tool-error` parts in
  // `content`, not in `toolResults`).
  providerExecuted?: boolean;
  result?: unknown;
  error?: string;
}

// Only a dispatch-local copy can carry parsed arguments between validation,
// review and execution. Direct execute() callers must still pass validation.
const prepared = new WeakMap<ToolCall, { parser?: object; value?: unknown }>();

export function dispatchCall(source: ToolCall): ToolCall {
  const call = { ...source };
  prepared.set(call, {});
  return call;
}

export function acceptArguments(call: ToolCall, parser: object, value: unknown) {
  if (prepared.has(call)) {
    call.args = value;
    prepared.set(call, { parser, value });
  }
  return true;
}

export function parsedArguments<T>(call: ToolCall, parser: object) {
  const entry = prepared.get(call);
  if (entry?.parser === parser) return { success: true as const, data: entry.value as T };
}
