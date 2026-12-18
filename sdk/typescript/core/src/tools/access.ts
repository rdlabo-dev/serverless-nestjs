import { available, type Availability } from './contract.js';

export const availability = Symbol('tool availability');
export function availabilityOf(entry: object) {
  return (entry as { [availability]?: Availability })[availability];
}

export const required = Symbol('required permissions');

type PermissionDeclaration = { [required]?: readonly string[] };

export function requirements(value: readonly string[]) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !Array.from(value).every(s => typeof s === 'string' && s.trim() === s && s.length)
  )
    throw new TypeError('Expected a nonempty list of permissions');
  return Object.freeze([...new Set<string>(value)]);
}

export function permits(needed: readonly string[] | undefined, granted?: readonly string[]) {
  return needed === undefined
    ? granted === undefined
    : Array.isArray(granted) && needed.every(permission => granted.includes(permission));
}

// Capture definitions once, never a caller or the result of a predicate.
export function toolAvailability(tools: Record<string, object>) {
  const checks = new Map<string, Availability>();
  for (const [name, entry] of Object.entries(tools)) {
    const source =
      !('kind' in entry) && 'tool' in entry && entry.tool && typeof entry.tool === 'object' ? entry.tool : entry;
    const enabled = availabilityOf(source);
    if (enabled !== undefined) checks.set(name, enabled);
  }
  if (!checks.size) return;
  const names = Object.keys(tools);
  return (context?: unknown, allowed: readonly string[] = names) =>
    allowed.filter(name => available(checks.get(name), context));
}

export type PermissionSource = { isPermission?(value: string): boolean };

export function declaredPermissions(name: string, needed: readonly string[] | undefined, auth: PermissionSource) {
  if (!needed) throw new TypeError('Declare permissions on authenticated tool: ' + name);
  const known = auth.isPermission?.bind(auth);
  if (known && !needed.every(known)) throw new TypeError('Unknown permission on tool: ' + name);
  return needed;
}

// Both agent providers use this same catalog before offering tools to the model.
export function agentPermissions(tools: Record<string, object>, auth?: PermissionSource) {
  if (!auth) {
    if (Object.values(tools).some(entry => (entry as PermissionDeclaration)?.[required] !== undefined))
      throw new TypeError('Tool permissions require auth');
    return () => [];
  }
  const entries = Object.entries(tools).map(([name, entry]) => {
    const needed = declaredPermissions(name, (entry as PermissionDeclaration)[required], auth);
    return { name, needed, enabled: availabilityOf(entry) };
  });
  return (granted: readonly string[], context?: object) =>
    entries.filter(e => permits(e.needed, granted) && available(e.enabled, context)).map(e => e.name);
}

export interface PermissionCatalog<P extends string> {
  isPermission(value: string): value is P;
}

/** Validate permission names independently of tool registration. */
export function definePermissions<const P extends Record<string, string>>(
  permissions: P,
): PermissionCatalog<P[keyof P]> {
  const known = new Set(requirements(Object.values(permissions)));
  return Object.freeze({ isPermission: (value: string): value is P[keyof P] => known.has(value) });
}
