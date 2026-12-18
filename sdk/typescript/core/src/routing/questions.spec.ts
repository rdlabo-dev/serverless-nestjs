import { expect, it } from 'vitest';
import { turnQuestions } from './questions.js';

function read(context: object | undefined) {
  return (context as { dialogue?: { role: string; content: string }[] })?.dialogue;
}

it('bounds the classifier dialogue to six prior messages and 512 code units each', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: i === 7 ? 'x'.repeat(1024) : 'message ' + i,
  }));
  const { options, hasPriorContext } = turnQuestions(undefined, undefined, undefined, messages);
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

it('keeps a host-supplied dialogue override intact and reports a lone question as fresh', () => {
  const { options, hasPriorContext } = turnQuestions({ context: { dialogue: 'override' } }, undefined, undefined, [
    { role: 'user', content: 'hello' },
  ]);
  expect(hasPriorContext).toBe(false);
  expect(read(options.context)).toBe('override');
});

it('lets a host context replace the projected dialogue', () => {
  const { options } = turnQuestions({ context: { dialogue: 'custom' } }, undefined, undefined, [
    { role: 'user', content: 'first' },
    { role: 'user', content: 'second' },
  ]);
  expect(read(options.context)).toBe('custom');
});

it('only projects role and text and never splits an emoji at the boundary', () => {
  const prefix = 'x'.repeat(511);
  const messages = [
    { role: 'user', content: prefix + '😀', privateId: 'secret' },
    { role: 'assistant', content: 'ok', privateId: 'secret' },
    { role: 'user', content: 'next' },
  ];
  const { options } = turnQuestions(undefined, undefined, undefined, messages);
  expect(options.context).toEqual({
    dialogue: [
      { role: 'user', content: prefix },
      { role: 'assistant', content: 'ok' },
    ],
  });
  expect(messages[0]?.content).toBe(prefix + '😀');
});
