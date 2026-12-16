/** A single contract for untrusted wire data, the consent UI and the resource server.
 * Parsers must reject unknown fields and return null or throw for invalid inputs.
 */
export function defineRestrictions<Selection extends object, Choices>(
  parse: (input: unknown) => Selection | null,
  parseChoices: (input: unknown) => Choices | null,
) {
  function decode(value: string): Selection | null {
    try {
      return typeof value === 'string' ? parse(JSON.parse(value)) : null;
    } catch {
      return null;
    }
  }
  return {
    decode,
    encode(value: Selection): string {
      const wire = JSON.stringify(value);
      if (!decode(wire)) throw new TypeError('Invalid restriction');
      return wire;
    },
    choices(input: unknown): Choices | null {
      try {
        return parseChoices(input);
      } catch {
        return null;
      }
    },
    policy<C extends object>(rules: {
      scopes?: readonly string[];
      choices(context: C, requested: readonly string[]): Choices;
      apply(context: C, selection: Selection, scopes: readonly string[]): C | null;
      contains?(parent: Selection, child: Selection): boolean;
    }) {
      return {
        choices: rules.choices,
        scopes: rules.scopes,
        apply(context: C, value: string, scopes: readonly string[]) {
          const selected = decode(value);
          return selected ? rules.apply(context, selected, scopes) : null;
        },
        contains(parent: string, child: string) {
          const from = decode(parent);
          const to = decode(child);
          return !!from && !!to && rules.contains?.(from, to) === true;
        },
      };
    },
  };
}

/** Validate a nonempty selection against live resource IDs or a parent grant. */
export function resourceSet<Id extends string | number>(
  available: readonly Id[],
  requested: readonly Id[],
): ReadonlySet<Id> | null {
  const allowed = new Set(available);
  const selected = new Set(requested);
  if (!selected.size || selected.size !== requested.length) return null;
  for (const id of selected) if (!allowed.has(id)) return null;
  return selected;
}
