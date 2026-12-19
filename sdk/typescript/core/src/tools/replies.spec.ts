import { expect, it } from 'vitest';
import { ReplyTool, replyTools } from './replies.js';

const ask = replyTools().find(tool => tool.name === ReplyTool.Ask)!;
function question(message: string, options?: unknown, clarification?: string) {
  return ask.execute!({ name: ask.name, args: { message, options, clarification } }, {});
}

it('advertises the confirmation intent to strict providers', () => {
  expect(ask.parameters).toMatchObject({
    required: expect.arrayContaining(['message', 'options', 'clarification']),
    properties: { clarification: { type: 'string', enum: ['yes_no', 'none'] } },
  });
});

it.each([
  ['Continuer ? Non ou Oui ?', ['Non', 'Oui']],
  ['هل تريد المتابعة؟ نعم أم لا؟', ['نعم', 'لا']],
  ['Continue? Yes／No', ['Yes', 'No']],
  ['¿Continuar? Sí o No', ['Si\u0301', 'No']],
] as const)('preserves the supplied order and spelling for %s', async (message, labels) => {
  expect(await question(message, labels, 'yes_no')).toEqual({
    message,
    clarification: 'yes_no',
    replyOptions: labels,
  });
});

it('never infers intent from labels or the number of choices', async () => {
  expect(await question('Yes or No?', ['Yes', 'No'])).toMatchObject({
    clarification: 'none',
    replyOptions: ['Yes', 'No'],
  });
  expect(await question('Yes／No', ['Yes', 'No'], 'none')).toMatchObject({ clarification: 'none' });
  expect(await question('A, B, C?', ['A', 'B', 'C'], 'yes_no')).toMatchObject({
    clarification: 'none',
    replyOptions: ['A', 'B', 'C'],
  });
  expect(await question('Which day?', [], 'invalid')).toBeUndefined();
});

it.each(
  [undefined, null, [], ['Sí'], ['Sí', 'No'], ['Sí', 'Si\u0301'], ['Sí', 'Sí', 'A'], ['Sí', 1]].map(options => ({
    options,
  })),
)('falls back to free text for invalid or missing choices $options', async ({ options }) => {
  expect(await question('Sí / A?', options, 'yes_no')).toEqual({ message: 'Sí / A?', clarification: 'none' });
});

it('requires separate occurrences for overlapping labels, in either order', async () => {
  expect(await question('Is 11 AM OK?', ['1 AM', '11 AM'])).toEqual({
    message: 'Is 11 AM OK?',
    clarification: 'none',
  });
  expect(await question('11 AM or 1 AM?', ['1 AM', '11 AM'])).toMatchObject({
    replyOptions: ['1 AM', '11 AM'],
  });
});
