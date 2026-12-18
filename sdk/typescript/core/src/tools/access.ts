import { available, type Availability } from './contract.js';

export const availability = Symbol('tool availability');
export function availabilityOf(entry: object) {
  return (entry as { [availability]?: Availability })[availability];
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

  const names = Object.keys(tools).sort();
  return (context?: unknown) => names.filter(name => available(checks.get(name), context));
}
