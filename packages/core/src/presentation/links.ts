import type { SourceValue } from './surface.js';

/** Match complete HTTP(S) references in generated prose against selected links only. */
export function sourceLinks(values: Iterable<SourceValue>) {
  const links = new Set<string>();
  for (const value of values) if (value.component === 'Link') links.add(value.url);
  return (text: string) => {
    // A full-width stop inside a hostname is a dot, not a word boundary.
    // Accept sentence punctuation only at the end of the entire token.
    for (const [token] of text.matchAll(/https?:[^\s<>]*/giu)) {
      if (!links.has(token) && !links.has(token.replace(/[.,。、）」]+$/u, ''))) return false;
    }
    return true;
  };
}
