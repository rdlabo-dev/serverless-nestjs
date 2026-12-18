export const requiresOwner = Symbol.for('@agent-inside/catalog-owner');
export function needsOwner(tools: object) {
  return (
    requiresOwner in tools ||
    Object.values(tools).some(entry => entry && typeof entry === 'object' && requiresOwner in entry)
  );
}

export const pairedDescription = Symbol('paired description');
export function descriptionOf(tool: object) {
  return (tool as { [pairedDescription]?: (visible: ReadonlySet<string>, requireApproval?: boolean) => string })[
    pairedDescription
  ];
}

// These policies must be bound by a builder before a handler can be dispatched.
export type BoundOptions = {
  needsApproval?: never;
  permissions?: never;
  kind?: never;
  paginate?: never;
  approve?: never;
  approval?: never;
  preview?: never;
  constraints?: never;
};

export function checkNoPermissions(options: object) {
  if ('permissions' in options) throw new TypeError('Declare permissions with createToolCatalog()');
}

export function checkBoundTool(tool: object) {
  checkNoPermissions(tool);
  if (
    'kind' in tool ||
    'paginate' in tool ||
    'approval' in tool ||
    'preview' in tool ||
    'consume' in tool ||
    'approve' in tool ||
    'constraints' in tool
  )
    throw new TypeError('Register operations with tool()');

  if ('needsApproval' in tool) throw new TypeError('Unexpected needsApproval outside an AI SDK tool');
}

export type Availability<C = unknown> = boolean | ((context: C) => boolean);

export function available<C>(enabled: Availability<C> | undefined, context: C) {
  if (typeof enabled !== 'function') return enabled !== false;
  const result = enabled(context);
  if (typeof result !== 'boolean') {
    // A rejected async predicate from a JavaScript caller must not go unobserved.
    void Promise.resolve(result).catch(() => {});
    throw new TypeError('Expected a synchronous boolean for enabled');
  }
  return result;
}
