// Keep the scripted example narrow. Never infer party size from unrelated numbers.
export function partySize(text) {
  const match =
    /^(?:(?:a )?table for )?([1-9]\d?|one|two|three|four|five|six|seven|eight)(?: guests?| people|名(?:様)?|人)?(?: tonight)?[?？.!]?$/i.exec(
      text.trim(),
    );
  if (!match) return null;
  const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  return Number(match[1]) || words.indexOf(match[1].toLowerCase()) + 1;
}
