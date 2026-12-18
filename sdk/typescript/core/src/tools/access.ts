import { available, type Availability } from './contract.js';

export const availability = Symbol('tool availability');
export function availabilityOf(entry: object) {
  return (entry as { [availability]?: Availability })[availability];
}

export const scopes = Symbol('OAuth scopes');
export function requirements(value: readonly string[]) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !Array.from(value).every(s => typeof s === 'string' && s.trim() === s && s.length)
  )
    throw new TypeError('Expected a nonempty list of scopes');
  return Object.freeze([...new Set<string>(value)]);
}

// Capture definitions once, never a caller or the result of a predicate.
export function toolAvailability(tools: Record<string, object>, authenticated = false) {
  const checks = new Map<string, Availability>();
  for (const [name, entry] of Object.entries(tools)) {
    const source =
      !('kind' in entry) && 'tool' in entry && entry.tool && typeof entry.tool === 'object' ? entry.tool : entry;
    const enabled = availabilityOf(source);
    if (authenticated && enabled === undefined) throw new TypeError('Declare enabled on authenticated tool: ' + name);
    if (enabled !== undefined) checks.set(name, enabled);
  }
  if (!checks.size && !authenticated) return;
  const names = Object.keys(tools);
  return (context?: unknown, allowed: readonly string[] = names) =>
    allowed.filter(name => available(checks.get(name), context));
}
