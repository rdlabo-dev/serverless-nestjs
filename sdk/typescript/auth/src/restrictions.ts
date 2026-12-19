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
    /** Parse a serialized selection and return null if it is invalid. */
    decode,
    /** Serialize a selection and throw if the parser rejects the result. */
    encode(value: Selection): string {
      const wire = JSON.stringify(value);
      if (!decode(wire)) throw new TypeError('Invalid restriction');
      return wire;
    },
    /** Validate the choices offered for consent and return null on failure. */
    choices(input: unknown): Choices | null {
      try {
        return parseChoices(input);
      } catch {
        return null;
      }
    },
    /** Adapt selection rules to a policy that accepts serialized restrictions. */
    policy<C extends object>(rules: {
      scopes?: readonly string[];
      choices(context: C, requested: readonly string[]): Choices;
      apply(context: C, selection: Selection, scopes: readonly string[]): C | null;
      contains?(parent: Selection, child: Selection): boolean;
    }) {
      return {
        /** List the choices this caller may grant. */
        choices: rules.choices,
        scopes: rules.scopes,
        /** Decode the selected restriction before narrowing access. */
        apply(context: C, value: string, scopes: readonly string[]) {
          const selected = decode(value);
          return selected ? rules.apply(context, selected, scopes) : null;
        },
        /** Check whether a delegated restriction stays within its parent. */
        contains(parent: string, child: string) {
          const from = decode(parent);
          const to = decode(child);
          return !!from && !!to && rules.contains?.(from, to) === true;
        },
      };
    },
  };
}
