// Read calls always pass the registered Standard Schema validator before Rust
// sees their arguments. Keep the provider schema intact and leave native string
// assertions to that validator. Unknown keywords still reach Rust for rejection.
export function readParameters(parameters) {
  const result = structuredClone(parameters);
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'string' || (Array.isArray(node.type) && node.type.includes('string'))) {
      if (typeof node.format === 'string') delete node.format;
      if (typeof node.pattern === 'string') delete node.pattern;
    }
    for (const child of Object.values(node.properties ?? {})) visit(child);
    if (Array.isArray(node.anyOf)) node.anyOf.forEach(visit);
    if (node.items) visit(node.items);
  }
  visit(result);
  return result;
}
