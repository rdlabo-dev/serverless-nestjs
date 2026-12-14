import { sourceLinks } from './links.js';
import { validTree } from './tree.js';
import { z } from 'zod';
import { source, type ReplyComponent, type SourceCatalog, type SourceValue } from './surface.js';

const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/);
export const authoring = z
  .object({
    message: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .nullable()
      .describe(
        'Your direct conversational answer, including any requested draft wording. Use null when the public source cards alone answer the question. Do not introduce, list or describe unseen media.',
      ),
    components: z
      .array(
        z.union([
          z.object({ id, component: z.enum(['Column', 'Row', 'List']), children: z.array(id).min(1).max(12) }).strict(),
          z.object({ id, component: z.literal('Card'), child: id }).strict(),
          z.object({ id, component: z.literal('Text'), text: z.string().trim().min(1).max(500) }).strict(),
          z.object({ id, source: z.string().max(100) }).strict(),
        ]),
      )
      .max(24),
  })
  .strict();

export async function compose<Surface>(
  createReplySurface: (nodes: ReplyComponent[]) => Surface,
  args: unknown,
  sources: SourceCatalog,
  readSources: (ids: string[]) => Promise<{ message?: string; values: Map<string, SourceValue> }>,
  restrictLinks = false,
): Promise<{ message: string; fields: never[]; action: null; surface?: Surface; historySummary?: string } | undefined> {
  const parsed = authoring.safeParse(args);
  if (!parsed.success) {
    return undefined;
  }
  const { message, components } = parsed.data;
  if (!components.length) {
    return message && (!restrictLinks || sourceLinks([])(message)) ? { message, fields: [], action: null } : undefined;
  }
  if (components.every((node) => node.id !== 'root' && !('children' in node) && !('child' in node))) {
    components.unshift({ id: 'root', component: 'Column', children: components.map((node) => node.id) });
  }
  if (!components.some((node) => node.id === 'root')) {
    const referenced = new Set(
      components.flatMap((node) => ('children' in node ? node.children : 'child' in node ? [node.child] : [])),
    );
    const roots = components.filter((node) => !referenced.has(node.id));
    if (roots.length === 1) {
      components.unshift({ id: 'root', component: 'Column', children: [roots[0]!.id] });
    }
  }
  if (!validTree(components) || components.some((node) => 'source' in node && !Object.hasOwn(sources, node.source))) {
    return undefined;
  }
  const ids = components.flatMap((node) => ('source' in node ? [node.source] : []));
  const data = ids.length ? await readSources([...new Set(ids)]) : undefined;
  if (data && !data.values.size) {
    return data.message ? { message: data.message, fields: [], action: null } : undefined;
  }
  const introduction = message ?? data?.message;
  if (!introduction) {
    return undefined;
  }
  if (restrictLinks) {
    const allowed = sourceLinks(ids.flatMap((id) => data?.values.get(id) ?? []));
    if (message && !allowed(message)) return;
    for (const node of components) if ('text' in node && !allowed(node.text)) return;
  }
  const resolved: ReplyComponent[] = [];
  for (const node of components) {
    if ('source' in node) {
      // A trusted resolver may return text or a link when media is unavailable.
      // Only leaf values are allowed. Layout and IDs belong to the validated tree.
      const value = source.safeParse(data?.values.get(node.source)).data;
      if (!value) {
        return undefined;
      }
      resolved.push({ ...value, id: node.id });
    } else {
      resolved.push(node);
    }
  }
  return {
    message: introduction,
    fields: [],
    action: null,
    surface: createReplySurface(resolved),
    historySummary: answerHistory(introduction, resolved),
  };
}

export function answerHistory(
  message: string,
  nodes: readonly ReplyComponent[],
  previous?: { message: string; historySummary: string },
): string {
  if (previous && !message.includes(previous.message))
    return [previous.historySummary, message].join('\n').slice(0, 1450);
  const evidence = nodes.flatMap((node) =>
    node.component === 'Text'
      ? [node.text]
      : node.component === 'Image'
        ? ['Image: ' + node['@accessibility'].label]
        : node.component === 'Map'
          ? [node.label]
          : node.component === 'Link'
            ? [node.text + ' ' + node.url]
            : [],
  );
  return [message, ...evidence].join('\n').slice(0, 1450);
}
