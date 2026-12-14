import { answerHistory } from './compose.js';
import { source, type ReplyComponent, type SourceValue } from './surface.js';
import { screenReply } from '../tools/controls.js';

export interface SourceReply {
  values: ReadonlyMap<string, SourceValue>;
  message?: string;
  plain?: boolean;
  separator?: string;
  /** Application wording for media that cannot be rendered. */
  alternative?: (value: SourceValue, id: string) => string | undefined;
}

export function renderSources<S>(create: (items: ReplyComponent[]) => S, ids: readonly string[], options: SourceReply) {
  const text: string[] = [];
  const nodes: ReplyComponent[] = [];
  for (const key of new Set(ids)) {
    const raw = options.values.get(key);
    if (!raw) continue;
    const value = source.parse(raw);
    if (value.component === 'Text') text.push(value.text);
    else if (options.plain) {
      const fallback =
        options.alternative?.(value, key) ??
        (value.component === 'Link'
          ? value.url
          : value.component === 'Map'
            ? value.label
            : value['@accessibility'].label);
      if (fallback) text.push(fallback);
    } else nodes.push({ id: 'item' + nodes.length, ...value });
  }
  const message = text.join(options.separator ?? '\n') || options.message;
  if (!message) return;
  return {
    ...screenReply(message),
    ...(nodes.length && {
      surface: create([{ id: 'root', component: 'Column', children: nodes.map((n) => n.id) }, ...nodes]),
    }),
    historySummary: answerHistory(message, nodes),
  };
}
