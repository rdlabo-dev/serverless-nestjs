export const pairedDescription = Symbol('paired description');
export function descriptionOf(tool: object) {
  return (tool as { [pairedDescription]?: (visible: ReadonlySet<string>) => string })[pairedDescription];
}

// Reject misplaced access settings even on a variable, spread or inherited property.
const unsupportedAccess = ['scopes', 'permission', 'permissions', 'enable', 'visible'] as const;
export type AccessBoundary = { [K in (typeof unsupportedAccess)[number]]?: never };

export function checkAccessKeys(options: object) {
  if (unsupportedAccess.some(key => key in options)) throw new TypeError('Use enabled on the tool');
}

export function checkBoundTool(tool: object) {
  checkAccessKeys(tool);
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
