import { fromEvidence } from '../tools/evidence.js';
import { answerHistory } from './compose.js';
import { sourceLinks } from './links.js';
import { renderSources, type SourceReply } from './render.js';
import { source, type ReplyComponent } from './surface.js';

export interface SourceDraft extends SourceReply {
  instructions: string;
  /** Additional public sources for drafting, independent of displayed attachments. */
  evidenceIds?: readonly string[];
  /** Literal text that must survive a rewrite. */
  requiredText?: readonly string[];
}

export function draftSources<S extends { createSurface: { components: ReplyComponent[] } }>(
  create: (items: ReplyComponent[]) => S,
  ids: readonly string[],
  options: SourceDraft,
  restrictLinks: boolean,
) {
  const fallback = renderSources(create, ids, options);
  if (!fallback) return;
  const nodes = fallback.surface?.createSurface.components ?? [];
  const selected = new Set(ids);
  const allowed = sourceLinks([...selected].flatMap((id) => options.values.get(id) ?? []));
  const requiredText = [...(options.requiredText ?? [])];
  const publicFacts = [...new Set([...selected, ...(options.evidenceIds ?? [])])].flatMap((id) => {
    const raw = options.values.get(id);
    if (!raw) return [];
    const value = source.parse(raw);
    switch (value.component) {
      case 'Text':
        return [id + ' ' + value.text];
      case 'Link':
        return [id + ' ' + value.text, ...(selected.has(id) ? [value.url] : [])];
      case 'Map':
        return [id + ' Map ' + value.label];
      case 'Image':
        return [id + ' Image'];
    }
  });
  const components = nodes.flatMap(({ component }) =>
    component === 'Image' || component === 'Link' || component === 'Map' ? [component] : [],
  );
  return fromEvidence(
    { publicFacts, requiredText: [...requiredText], components, registeredReply: fallback.message },
    {
      instructions: options.instructions,
      fallback,
      format(message) {
        if (requiredText.some((text) => !message.includes(text)) || (restrictLinks && !allowed(message)))
          return undefined;
        return { ...fallback, message, historySummary: answerHistory(message, nodes, fallback) };
      },
    },
  );
}
