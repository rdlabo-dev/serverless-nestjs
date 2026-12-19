// At most four choices. Try each display order, consuming each occurrence once.
function containsChoices(text: string, labels: string[], start = 0): boolean {
  if (!labels.length) return true;
  return labels.some((label, index) => {
    const at = text.indexOf(label, start);
    return (
      at >= 0 &&
      containsChoices(
        text,
        labels.filter((_, i) => i !== index),
        at + label.length,
      )
    );
  });
}

export function offeredChoices(message: string, labels: string[]) {
  if (labels.length < 2 || labels.length > 4) return false;
  const keys = labels.map(label => label.normalize());
  return new Set(keys).size === labels.length && containsChoices(message.normalize(), keys);
}
