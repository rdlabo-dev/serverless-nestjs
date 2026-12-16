export function validTree(nodes: readonly { id: string; children?: string[]; child?: string }[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) return false;
  const seen = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    const node = byId.get(id);
    if (!node || seen.has(id) || depth > 5) {
      return false;
    }
    seen.add(id);
    if (node.children) {
      return node.children.every((child) => visit(child, depth + 1));
    }
    return node.child === undefined || visit(node.child, depth + 1);
  };
  return visit('root', 0) && seen.size === nodes.length;
}
