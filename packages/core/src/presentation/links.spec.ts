import { expect, it } from 'vitest';
import { sourceLinks } from './links.js';

const url = 'https://example.org';
const allowed = sourceLinks([{ component: 'Link', text: 'Menu', url }]);

it.each(['．', '.', '،', '؟', '।', '，', '»', ')', '）', '．”'])('accepts trailing punctuation %s', (suffix) => {
  expect(allowed(url + suffix)).toBe(true);
});

it.each(['．other', '.other', '/other', '?', ':', ';', '?x', '#other', '@other', '، https://other.example'])(
  'does not accept a different destination %s', (suffix) => {
    expect(allowed(url + suffix)).toBe(false);
  },
);

it('keeps punctuation belonging to the selected URL', () => {
  const menu = url + '/menu(v2)';
  const check = sourceLinks([{ component: 'Link', text: 'Menu', url: menu }]);
  expect(check(menu + '۔')).toBe(true);
  expect(check(menu.slice(0, -1))).toBe(false);
});
