import { expect, it } from 'vitest';
import { lookupQuestion, readOptions, turnClassifier, turnQuestions } from './questions.js';

function read(context: object | undefined) {
  return (context as { dialogue?: { role: string; content: string }[] })?.dialogue;
}

it('bounds the classifier dialogue to six prior messages and 512 code units each', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: i === 7 ? 'x'.repeat(1024) : 'message ' + i,
  }));
  const { options, hasPriorContext } = turnQuestions(undefined, messages);
  expect(hasPriorContext).toBe(true);
  expect(read(options.context)?.map(message => message.content)).toEqual([
    'message 3',
    'message 4',
    'message 5',
    'message 6',
    'x'.repeat(512),
    'message 8',
  ]);
});

it('treats a single question as fresh', () => {
  const { options, hasPriorContext } = turnQuestions(undefined, [{ role: 'user', content: 'hello' }]);
  expect(hasPriorContext).toBe(false);
  expect(options.context).toBeUndefined();
  expect(options.questions).toEqual({});
});

it('only projects role and text and never splits an emoji at the boundary', () => {
  const prefix = 'x'.repeat(511);
  const messages = [
    { role: 'user', content: prefix + '😀', privateId: 'secret' },
    { role: 'assistant', content: 'ok', privateId: 'secret' },
    { role: 'user', content: 'next' },
  ];
  const { options } = turnQuestions(undefined, messages);
  expect(options.context).toEqual({
    dialogue: [
      { role: 'user', content: prefix },
      { role: 'assistant', content: 'ok' },
    ],
  });
  expect(messages[0]?.content).toBe(prefix + '😀');
});

it('keeps the fallback local even when other is a selectable read', async () => {
  const question = lookupQuestion(
    ['other', 'other_'].map(name => ({ name, description: name, parameters: {} })),
    true,
  );
  const models = { routine: 'one', reasoning: 'one', advanced: 'one' };
  for (const label of ['other', 'other_', 'other__']) {
    const classify = turnClassifier(
      async () => ({ tokens: 1, answers: { read: { type: 'choice', choice: label, confidence: 1 } } }),
      models,
      true,
      readOptions(question),
    );
    const result = await classify!('choose', false);
    expect(result?.metadata.read).toBe(label === 'other__' ? undefined : label);
  }
});

it('preserves explicit decisions and automatic multi-model routing', () => {
  const single = { routine: 'one', reasoning: 'one', advanced: 'one' };
  const decide = async () => undefined;
  const options = readOptions(undefined);
  expect(turnClassifier(decide, single, true, options)).toBeUndefined();
  expect(turnClassifier(decide, single, false, options)).toBeTypeOf('function');
  expect(turnClassifier(decide, { ...single, advanced: 'two' }, true, options)).toBeTypeOf('function');
});
