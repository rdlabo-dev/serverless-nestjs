import type { ScreenLookup, ScreenOperation } from '../tools/scoped-reads.js';

// Only the active primary can supply the scope of a restricted lookup.
export function resolveScreenTools<Reply extends object>(
  tools: readonly ScreenOperation<Reply>[],
  configured?: ScreenLookup,
) {
  const groups = new Map<string, ScreenLookup & { tools: ScreenOperation<Reply>[] }>();
  function register(lookup: ScreenLookup) {
    if (!lookup || typeof lookup.key !== 'string' || !lookup.key.trim() || groups.has(lookup.key))
      throw new TypeError('Expected one primary lookup tool per key');
    groups.set(lookup.key, { ...lookup, tools: [] });
  }
  if (configured) register(configured);
  for (const tool of tools) {
    if (tool.lookup === undefined) continue;
    if (tool.topic !== undefined || tool.read || tool.presentation)
      throw new TypeError('Expected one primary lookup tool: ' + tool.name);
    register(tool.lookup);
  }
  const reads: { tool: ScreenOperation<Reply>; instructions?: string; related?: string; fallback: boolean }[] = [];

  const extra: ScreenOperation<Reply>[] = [];
  for (const tool of tools) {
    const key = tool.lookup?.key ?? tool.topic;
    const member = key === undefined ? undefined : groups.get(key);
    if (tool.topic !== undefined && !member && !tool.read) throw new TypeError('Missing lookup for tool: ' + tool.name);
    if (member && tool.read === 'reference') throw new TypeError('Reference tools cannot supply lookup records');
    if (tool.read)
      reads.push({ tool, instructions: tool.instructions, related: member?.key, fallback: tool.read !== 'reference' });
    else if (member && tool.lookup) member.tools.unshift(tool);
    else if (member) member.tools.push(tool);
    else extra.push(tool);
  }
  if ([...groups.values()].some((group) => !group.tools.length))
    throw new TypeError('Expected at least one lookup tool');

  return { reads, lookups: [...groups.values()], tools: extra };
}
