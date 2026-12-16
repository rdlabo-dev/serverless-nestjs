import type { SourceValue } from './surface.js';

/** Match complete HTTP(S) references in generated prose against selected links only. */
export function sourceLinks(values: Iterable<SourceValue>) {
  const links: string[] = [];
  for (const value of values) if (value.component === 'Link') links.push(value.url);
  return (text: string) => {
    // A full-width stop inside a hostname is a dot, not a word boundary.
    // Accept sentence punctuation only at the end of the entire token.
    for (const [token] of text.matchAll(/https?:[^\s<>]*/giu)) {
      // Preserve punctuation within a registered path and reject query or port delimiters.
      const matched = links.some((url) => {
        if (!token.startsWith(url)) return false;
        const suffix = token.slice(url.length);
        if (!suffix) return true;
        if (/[!?:;]/.test(suffix)) return false;
        return /^[\p{Terminal_Punctuation}\p{Close_Punctuation}\p{Final_Punctuation}]+$/u.test(suffix);
      });
      if (!matched) return false;
    }
    return true;
  };
}
