// Budget only the model-facing data. Keep complete records for storage and
// never make a partial list look like a complete result.
const encoder = new TextEncoder();

export function outputLimit(bytes = 24576) {
  if (!Number.isSafeInteger(bytes) || bytes < 128)
    throw new RangeError('maxToolOutputBytes must be an integer of at least 128');
  return bytes;
}

export function jsonBytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).length;
}

// Prefer recent evidence, retaining call/result pairs even when the payload
// cannot fit. Protocol framing and omission notices are outside this budget.
export function omittedOutputs<T>(rows: readonly T[], value: (row: T) => unknown, remaining: number) {
  const omitted = new Map<T, { completed: true; outputOmitted: true; originalBytes: number }>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    const bytes = jsonBytes(value(row));
    if (bytes > remaining) omitted.set(row, { completed: true, outputOmitted: true, originalBytes: bytes });
    else remaining -= bytes;
  }
  return omitted;
}
