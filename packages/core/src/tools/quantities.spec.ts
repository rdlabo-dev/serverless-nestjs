import { it, expect } from 'vitest';
import { matchQuantities } from './quantities.js';

it.each([
  ['3、4、5', '販売は３羽、４羽と５羽', '羽', '3、4、5'],
  ['3、4、5', '販売は3、4、5羽', '羽', '3、4、5'],
  ['1.5', '仕込み済み1.5 kg', 'kg', '1.5'],
  ['5', 'マイナス 5羽', '羽', undefined],
  ['5', '− 5羽', '羽', undefined],
  ['500', '仕込み済み1,500羽', '羽', undefined],
  ['1,500', '仕込み済み1,500羽', '羽', undefined],
  ['234', '仕込み済み１，２３４羽', '羽', undefined],
  ['2', '1/2羽', '羽', undefined],
  ['2', '½羽', '羽', undefined],
  ['3,4,5', '3,4,5羽', '羽', '3、4、5'],
  ['5', '在庫1,005羽、仕込み済み5羽', '羽', '5'],
  ['5', '丸鶏は5羽半仕込み済み', '羽', undefined],
  ['5', '5羽 半', '羽', undefined],
  ['5', '15羽', '羽', undefined],
  ['5', '1.5羽', '羽', undefined],
  ['15', '1 5羽', '羽', undefined],
  ['5', '5kg', 'g', undefined],
  ['5', '5kg', 'k', undefined],
  ['3', '1e3 kg', 'kg', undefined],
  ['3', '3 kg²', 'kg', undefined],
  ['3', '1e3 kg, then 3 kg', 'kg', '3'],
  ['3、5', '3、4、5羽', '羽', undefined],
  ['3', '3羽', '個', undefined],
] as const)('grounds %s in %s with unit %s', (value, source, unit, expected) => {
  expect(matchQuantities(source, value, unit)?.values.join('、')).toBe(expected);
});

it('consumes a quantity only once and rejects negative values', () => {
  const match = matchQuantities('3,4,5 kg', '3,4,5', 'kg');
  expect(match?.values).toEqual(['3', '4', '5']);
  expect(matchQuantities(match!.remaining, '5', 'kg')).toBeUndefined();
  expect(matchQuantities('minus 5 kg', '5', 'kg')).toBeUndefined();
});

it('skips a long unrelated digit run before the supported quantity', () => {
  expect(matchQuantities('0'.repeat(100_000) + '、5羽', '5', '羽')?.values).toEqual(['5']);
});
