// Host business calls for both TypeScript paths. No turn policy here.
export function inventory() {
  const calls: string[] = [];
  const counts: number[] = [];
  return {
    calls,
    counts,
    async stock({ sku }: { sku: string }) {
      calls.push('stock:' + sku);
      const count = sku === 'red' ? 12 : 4;
      counts.push(count);
      return count;
    },
    async reserve({ sku }: { sku: string }) {
      calls.push('reserve:' + sku);
      return 'Reserved ' + sku + '.';
    },
  };
}
