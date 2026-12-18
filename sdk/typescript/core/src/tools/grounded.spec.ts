import { expect, it } from 'vitest';
import { groundedTools } from './grounded.js';
import { ReplyTool, replyTools } from '../structured.js';

const stock = { name: 'stock', description: 'Count items' };
const price = { name: 'price', description: 'Price of an item' };
const { ask } = replyTools();
const answer = { name: ReplyTool.Answer, description: 'Answer' };
const tools = [stock, price, ask, answer];
it('restricts ambiguous turns and derives the lookup topic from the tool', () => {
  const plan = groundedTools({ tools, reads: [price], lookups: [{ tools: [stock], fallbackReads: [] }] });
  expect(plan.tools).toEqual([stock, ask]);
  expect(plan.directReads).toMatchObject({ guidance: expect.stringContaining(stock.description) });
  expect(plan.branches?.lookup?.choices.other?.tools).toEqual(tools);
  expect(plan.branches?.lookup?.choices.lookup?.tools).toEqual([stock, ask]);
});
it('does not grant a custom ask_user access to restricted lookup routes', () => {
  const custom = { ...ask };
  const plan = groundedTools({ tools: [stock, custom], reads: [], lookups: [{ tools: [stock] }] });
  expect(plan.tools).toEqual([stock]);
  expect(plan.branches?.lookup?.choices.lookup?.tools).toEqual([stock]);
  expect(plan.branches?.lookup?.choices.other?.tools).toContain(custom);
});
it('rejects substituted, duplicate, interactive or overlapping reads', () => {
  for (const reads of [[{ ...price }], [price, price], [ask], [answer], [stock]])
    expect(() => groundedTools({ tools, reads, lookups: [{ tools: [stock] }] })).toThrow(TypeError);
  for (const tool of [
    { ...stock, presentation: true },
    { ...stock, confirmation: {} },
  ])
    expect(() => groundedTools({ tools: [tool], reads: [tool] })).toThrow(TypeError);
});
