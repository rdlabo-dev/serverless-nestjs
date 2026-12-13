// These policies must be bound by a builder before a handler can be dispatched.
export type SdkOptions = { kind?: never; approve?: never; constraints?: never };
export type BoundOptions = SdkOptions & { needsApproval?: never };

export function checkSdkOptions(tool: object) {
  if ('kind' in tool || 'approve' in tool || 'constraints' in tool)
    throw new TypeError('Register operations with tool or defineTool');
}

export function checkBoundTool(tool: object) {
  checkSdkOptions(tool);
  if ('needsApproval' in tool) throw new TypeError('Unexpected needsApproval outside an AI SDK tool');
}
