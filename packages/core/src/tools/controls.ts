// The host presents these proposals. No model call can press a control.
export type Step = {
  message: string;
  fields: { id: number; value: string }[];
  action: number | null;
  replyOptions?: string[] | undefined;
  clarification?: 'none' | 'yes_no' | undefined;
};

export function screenReply(message: string, details?: Partial<Omit<Step, 'message'>>): Step {
  if (!details) return { fields: [], action: null, message };
  const { message: _previous, ...rest }: Partial<Step> = details;
  if (rest.replyOptions === undefined) delete rest.replyOptions;
  if (rest.clarification === undefined) delete rest.clarification;
  return { message, ...rest, fields: details.fields ?? [], action: details.action ?? null };
}

/** Turn a localized table of static explanations into fixed classifier replies. */
export function localizedConstraints<L extends string>(
  rules: Record<string, { description: string } & Record<L, string>>,
  locale: L,
): Record<string, { description: string; reply: Step }> {
  return Object.fromEntries(
    Object.entries(rules).map(([name, rule]) => {
      const message = rule[locale];
      if (typeof message !== 'string' || !message.trim()) throw new TypeError('Missing localized reply: ' + name);
      return [name, { description: rule.description, reply: screenReply(message) }];
    }),
  );
}
