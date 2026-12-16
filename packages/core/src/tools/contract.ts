export const requiresOwner = Symbol.for('@agent-inside/catalog-owner');
export function needsOwner(tools: object) {
  return requiresOwner in tools || Object.values(tools).some(entry => entry && typeof entry === 'object' && requiresOwner in entry);
}

// These policies must be bound by a builder before a handler can be dispatched.
export type SdkOptions = { permissions?: never; kind?: never; paginate?: never; approve?: never; constraints?: never };
export type BoundOptions = SdkOptions & { needsApproval?: never };

export function checkNoPermissions(options: object) {
  if ('permissions' in options) throw new TypeError('Declare permissions with createToolCatalog()');
}

export function checkSdkOptions(tool: object) {
  checkNoPermissions(tool);
  if ('kind' in tool || 'paginate' in tool || 'approve' in tool || 'constraints' in tool)
    throw new TypeError('Register operations with tool()');
}

export function checkBoundTool(tool: object) {
  checkSdkOptions(tool);
  if ('needsApproval' in tool) throw new TypeError('Unexpected needsApproval outside an AI SDK tool');
}
