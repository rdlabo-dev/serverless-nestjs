/** Classification sees only explicit host facts and active, authorized lookups. */
export function routingFacts<F extends object>(
  reads: readonly { lookup?: { facts?: object } }[],
  facts?: F,
  selectedRecord?: string,
) {
  const hints = reads.flatMap((read) => (read.lookup?.facts ? [read.lookup.facts] : []));
  if (selectedRecord) hints.push({ selectedRecord });
  if (!hints.length) return facts;
  const keys = new Set<string>();
  for (const source of [...hints, facts ?? {}]) {
    for (const key of Object.keys(source)) {
      if (keys.has(key)) throw new TypeError('Duplicate routing fact: ' + key);
      keys.add(key);
    }
  }
  const combined: Record<string, unknown> = Object.fromEntries(hints.flatMap((h) => Object.entries(h)));
  return Object.assign(combined, facts);
}
