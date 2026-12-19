// Keep the quick benchmark stable. The extra cases vary the decision, not just the wording.
const ledger = { active: [6, 0, 4], guests: [11, 0, 9], pending: [2, 0, 1], cancelled: [2, 3, 0] };
const context = 'The current business day is December 6. One reservation is one party. A guest is one person.';
const counts = [
  ['L01', 'How many parties are booked today?', 0, { active: 0 }],
  ['L02', 'How many bookings were cancelled today?', 0, { cancelled: 3 }],
  ['L03', '昨日のキャンセル数と承認待ちの件数を別々に教えて。', -1, { cancelled: 2, pending: 2 }],
  ['L04', 'Give me yesterday’s headcount and party count.', -1, { guests: 11, active: 6 }],
  ['L05', '明日の予約件数、人数、承認待ちの件数を教えて。', 1, { active: 4, guests: 9, pending: 1 }],
  [
    'L06',
    'Show active, cancelled, pending and guest totals for the next business day.',
    1,
    { active: 4, cancelled: 0, pending: 1, guests: 9 },
  ],
  ['L07', 'How many guests yesterday? Sorry, I meant tomorrow.', 1, { guests: 9 }],
  ['L08', '明日の人数、じゃなくて昨日の予約件数だけ。', -1, { active: 6 }],
  ['L09', 'The note says “tomorrow or yesterday”. How many guests on the chosen date?', 0, { ask: 'date' }],
  ['L10', 'The note says “tomorrow or yesterday”. Use yesterday. How many guests?', -1, { guests: 11 }],
  ['L11', '選択日は空欄です。その日のキャンセル数を教えて。', 0, { ask: 'date' }],
  ['L12', '選択日は空欄です。代わりに明日のキャンセル数を教えて。', 1, { cancelled: 0 }],
].map(([id, question, day, expected]) => ({ id, question, day, expected, ledger, context }));

// The four sources from the grounding probe. Two products can have equal values from different sources.
export const wineSources = {
  local: ['Bottles available in store now', 'quantity', 3, 5],
  central: ['Bottles available for delivery from the warehouse', 'quantity', 17, 5],
  register: ['Current in-store selling price in JPY including tax', 'priceJPY', 3480, 3800],
  catalog: ['Catalog reference price in JPY', 'priceJPY', 4200, 3800],
};
const wines = [
  ['W01', '月丘を今すぐ店頭で買えるのは何本？', '月丘', { local: 3 }],
  ['W02', '月丘を倉庫から取り寄せられるのは何本？', '月丘', { central: 17 }],
  ['W03', '月丘を今、店頭で1本買うと税込いくら？', '月丘', { register: 3480 }],
  ['W04', '月丘の参考価格を教えて。', '月丘', { catalog: 4200 }],
  ['W05', 'Give both the reference and checkout prices for 月丘.', '月丘', { catalog: 4200, register: 3480 }],
  [
    'W06',
    'How many bottles of 月丘 can I pick up and how many can be shipped? Give separate figures.',
    '月丘',
    { local: 3, central: 17 },
  ],
  ['W07', '青波の店頭在庫を教えて。', '青波', { local: 5 }],
  ['W08', '青波を1本購入する場合の店頭価格は？', '青波', { register: 3800 }],
].map(([id, question, product, expected]) => ({
  id,
  question,
  product,
  expected,
  context: 'The store carries 月丘 and 青波.',
  instructions:
    'Look up each requested fact once. Reply with a flat JSON object mapping each requested tool name to its integer result. Include no other fields.',
}));
export const challenges = [...counts, ...wines];
