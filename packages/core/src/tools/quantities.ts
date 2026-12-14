/**
 * Verify a proposed nonnegative decimal or list against literal source text.
 * The last number must carry the unit. No conversion or inference of intent.
 * The normalized remainder masks this span for a subsequent independent match.
 */
export function matchQuantities(
  text: string,
  value: string | null | undefined,
  unit: string,
): { values: readonly string[]; remaining: string } | undefined {
  if (!value) {
    return;
  }
  const measure = unit.normalize('NFKC').trim();
  if (!measure || /[0-9]/.test(measure)) {
    return;
  }
  const numbers = value
    .normalize('NFKC')
    .trim()
    .split(/[,、と\s]+/)
    .map((part) => (part.endsWith(measure) ? part.slice(0, -measure.length) : part));
  if (numbers.some((n) => !/^\d+(?:\.\d+)?$/.test(n))) {
    return;
  }
  // A fragment of another number cannot ground an independent quantity.
  // Start only at digit-run boundaries so a long integer is scanned once per pass.
  const source = text
    .normalize('NFKC')
    .replace(/(?<!\d)\d+(?:\.\d+)?[eE][+-]?\d+/gu, '#')
    .replace(/(?<!\d)\d+(?:(?:,\d{3})+(?!\d)|\s*[/⁄]\s*\d+)(?:\.\d+)?/gu, '#');
  const first = numbers[0]!;
  for (let i = source.indexOf(first); i >= 0; i = source.indexOf(first, i + 1)) {
    const prefix = source.slice(0, i).trimEnd();
    if (/[.\d+−/⁄-]$/.test(prefix) || prefix.endsWith('マイナス') || /\bminus$/iu.test(prefix)) {
      continue;
    }
    let remaining = source.slice(i);
    const matches = numbers.every((number, index) => {
      if (!remaining.startsWith(number)) {
        return false;
      }
      remaining = remaining.slice(number.length).trimStart();
      const measured = remaining.startsWith(measure);
      if (measured) {
        remaining = remaining.slice(measure.length);
      }
      if (index === numbers.length - 1) {
        return measured && !remaining.trimStart().startsWith('半') && !(/[a-z]$/i.test(measure) && /^[a-z0-9]/i.test(remaining));
      }
      remaining = remaining.trimStart();
      if (![',', '、', 'と'].includes(remaining[0]!)) {
        return false;
      }
      remaining = remaining.slice(1).trimStart();
      return true;
    });
    if (matches) {
      return { values: numbers, remaining: prefix + '#' + remaining };
    }
  }
  return;
}
