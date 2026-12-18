import { expect, it, vi } from 'vitest';
import { createReplySession } from './index.js';

const pair = { question: 'q', id: 'a' };
function work() {
  return {
    acquire: vi.fn(async () => true),
    answer: vi.fn(async () => true),
    release: vi.fn(async () => {}),
  };
}

it('claims before answering and excludes another request even while the claim is pending', async () => {
  const active = vi.fn();
  const session = createReplySession(active);
  const tasks = work();
  const first = session.run(pair, tasks);
  expect(active).not.toHaveBeenCalled();
  expect(await session.run({ ...pair, id: 'other' }, tasks)).toBe(false);
  expect(await first).toBe(true);
  expect(tasks.acquire).toHaveBeenCalledOnce();
  expect(tasks.answer).toHaveBeenCalledOnce();
  expect(active.mock.calls).toEqual([[pair], [undefined]]);
  expect(tasks.release).not.toHaveBeenCalled();
});

it('releases only known incomplete work, leaving ambiguous writes for reconciliation', async () => {
  const session = createReplySession(() => {});
  const tasks = work();
  tasks.acquire.mockResolvedValueOnce(false);
  expect(await session.run(pair, tasks)).toBe(false);
  expect(tasks.answer).not.toHaveBeenCalled();
  tasks.answer.mockRejectedValueOnce(Error('lost receipt'));
  await expect(session.run(pair, tasks)).rejects.toThrow('lost receipt');
  expect(tasks.release).not.toHaveBeenCalled();
  tasks.answer.mockResolvedValueOnce(false);
  expect(await session.run(pair, tasks)).toBe(false);
  expect(tasks.release).toHaveBeenCalledOnce();
});

it('does not start an answer after switching away during a claim', async () => {
  const session = createReplySession(() => {});
  const tasks = work();
  const pending = session.run(pair, tasks);
  session.close();
  expect(await pending).toBe(false);
  expect(tasks.answer).not.toHaveBeenCalled();
  expect(tasks.release).not.toHaveBeenCalled();
});

it('cannot clear the next session or release a claim after the owner changes', async () => {
  const active = vi.fn();
  const session = createReplySession(active);
  const tasks = work();
  tasks.answer.mockImplementationOnce(async () => {
    session.close();
    active('new owner');
    session.close();
    return false;
  });
  expect(await session.run(pair, tasks)).toBe(false);
  expect(tasks.release).not.toHaveBeenCalled();
  expect(active).toHaveBeenLastCalledWith('new owner');
});

it('does not generate when activation closes the session synchronously', async () => {
  const session = createReplySession(active => {
    if (active) session.close();
  });
  const tasks = work();
  expect(await session.run(pair, tasks)).toBe(false);
  expect(tasks.answer).not.toHaveBeenCalled();
  expect(tasks.release).not.toHaveBeenCalled();
});
