// Canonical base-ten spelling of a provider number, including sub-cent amounts.
export function decimal(amount: number) {
  const [digits, exponent] = amount.toString().split('e');
  if (exponent === undefined) return digits;
  const coefficient = digits.split('.').join('');
  const split = 1 + Number(exponent);
  if (split <= 0) return '0.' + '0'.repeat(-split) + coefficient;
  if (split >= coefficient.length) return coefficient.padEnd(split, '0');
  return coefficient.slice(0, split) + '.' + coefficient.slice(split);
}

// Add nonnegative decimal prices multiplied by integer quantities. A rate per
// million shifts the decimal point by six places without binary rounding.
export function amount(terms: readonly (readonly [number | string, number])[], shift = 0) {
  let sum = 0n;
  let scale = 0;
  for (const [price, count] of terms) {
    const value = typeof price === 'number' ? decimal(price) : price;
    const [whole, fraction = '', extra] = value.split('.');
    if (extra !== undefined || !whole || value.length > 1024 ||
        [...whole + fraction].some(c => c < '0' || c > '9')) throw new RangeError('Invalid decimal amount');
    const common = Math.max(scale, fraction.length);
    sum *= 10n ** BigInt(common - scale);
    sum += BigInt(whole + fraction) * BigInt(count) * 10n ** BigInt(common - fraction.length);
    scale = common;
  }
  scale += shift;
  const digits = String(sum).padStart(scale + 1, '0');
  if (!scale) return digits;
  const whole = digits.slice(0, -scale);
  let tail = digits.slice(-scale);
  while (tail.endsWith('0')) tail = tail.slice(0, -1);
  return tail ? whole + '.' + tail : whole;
}

// Compare the whole sum before converting it back to the host's numeric view.
export function exceeds(limit: number, terms: readonly (number | string)[]) {
  const [whole, fraction = ''] = amount(terms.map(n => [n, 1])).split('.');
  const [bound, remainder = ''] = decimal(limit).split('.');
  if (whole.length !== bound.length) return whole.length > bound.length;
  return whole === bound ? fraction > remainder : whole > bound;
}
