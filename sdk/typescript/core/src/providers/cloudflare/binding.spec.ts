import { expect, it, vi } from 'vitest';
import { workersProvider } from './binding.js';

it('honors the host deadline and sends gateway settings only to Workers', async () => {
  const run = vi.fn(async () => ({ usage: { total_tokens: 5 } }));
  const settings = () => ({ effort: 'low' as const, maxOutputTokens: 1200 });
  const provider = workersProvider({ run }, 'gw', { settings, timeoutMs: 4000 })(models);
  expect(await provider.transport(query)).toMatchObject({ tokens: 5 });
  expect(run).toHaveBeenCalledWith(
    'openai/small',
    expect.objectContaining({ reasoning: { effort: 'low' }, max_output_tokens: 1200 }),
    { gateway: { id: 'gw', skipCache: true, collectLog: false, requestTimeoutMs: 4000 } },
  );
  const expired = workersProvider({ run }, 'gw', { settings, deadline: Date.now() })(models);
  expect(await expired.transport(query)).toMatchObject({ status: 'unavailable' });
  expect(run).toHaveBeenCalledTimes(1);
});

const models = { routine: 'small', reasoning: 'middle', advanced: 'large' };
const query = { model: 'small', input: [], tools: [] };

it('keeps parallel streaming and JSON costs scoped to their own log ID', async () => {
  const getLog = vi.fn(async (id: string) => ({ id, cost: id === 'stream' ? 0.02 : 0.01 }));
  const provider = workersProvider(
    {
      gateway: () => ({ getLog }),
      async run(_model: string, body: Record<string, unknown>) {
        const response = { usage: { total_tokens: 5 } };
        const headers = { 'cf-aig-log-id': body.stream ? 'stream' : 'json' };
        return body.stream
          ? new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n', {
              headers,
            })
          : Response.json({ success: true, result: response }, { headers });
      },
    },
    'gw',
  );
  if (typeof provider !== 'function') throw Error('Expected a model factory');
  const { transport } = provider(models);
  const [stream, json] = await Promise.all([transport(query, async () => {}), transport(query)]);
  expect(stream.cost).toBe(0.02);
  expect(json.cost).toBe(0.01);
  expect(getLog).toHaveBeenCalledTimes(2);
});

it('preserves zero and never guesses a missing, unavailable or mismatched charge', async () => {
  const getLog = vi.fn(async (id: string) => {
    if (id === 'missing') throw Error('no log');
    return { id: 'someone-else', cost: 2 };
  });
  for (const id of ['free', 'missing', 'wrong', '']) {
    const provider = workersProvider(
      {
        gateway: () => ({ getLog }),
        async run() {
          return Response.json(
            { usage: { total_tokens: 3, cost: id === 'free' ? 0 : -1 } },
            { headers: { 'cf-aig-log-id': id } },
          );
        },
      },
      'gw',
    );
    if (typeof provider !== 'function') throw Error('Expected a model factory');
    const sample = await provider(models).transport(query);
    expect(sample.tokens).toBe(3);
    expect(sample.cost).toBe(id === 'free' ? 0 : undefined);
  }
  expect(getLog.mock.calls).toEqual([['missing'], ['wrong']]);
});

it('consumes cross-realm Workers binding responses for both classification and generation', async () => {
  const provider = workersProvider(
    {
      async run(model: string) {
        const result = model.startsWith('typesafe/')
          ? { answers: {}, usage: { input_tokens: 4, output_tokens: 2 } }
          : { usage: { total_tokens: 7 } };
        return { ok: true, headers: { get: () => null }, json: async () => ({ result }) };
      },
      gateway: () => ({ getLog: async (id: string) => ({ id }) }),
    },
    'gw',
  )(models);
  expect(await provider.jev({ state: { question: '?', hasPriorContext: false }, questions: {} })).toMatchObject({
    tokens: 6,
  });
  expect(await provider.transport(query)).toMatchObject({ tokens: 7 });
});

it('preserves retry-after and context errors across the Workers binding', async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'retry-after': '0.25' } }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'context_length_exceeded' } }, { status: 400 }));
  const provider = workersProvider({ run }, 'gw')(models);
  await expect(provider.transport(query)).resolves.toMatchObject({
    status: 'unavailable',
    reason: 'rate_limit',
    retryAfterMs: 250,
  });
  await expect(provider.transport(query)).resolves.toMatchObject({
    status: 'unavailable',
    reason: 'context_length_exceeded',
  });
});

it.each(['failed', 'incomplete', 'partial', 'stream', 'http', 'free'])(
  'resolves each failed charge once: %s',
  async kind => {
    const getLog = vi.fn(async (id: string) => ({ id, cost: kind === 'http' ? undefined : 0.02 }));
    const provider = workersProvider(
      {
        gateway: () => ({ getLog }),
        async run() {
          const headers = { 'cf-aig-log-id': kind };
          const response = {
            status: kind === 'partial' ? 'completed' : kind === 'incomplete' ? 'incomplete' : 'failed',
            usage: {
              input_tokens: 12,
              ...(kind === 'partial' ? {} : { total_tokens: 15 }),
              ...(kind === 'free' ? { cost: 0 } : {}),
            },
          };
          return kind === 'stream'
            ? new Response('data: ' + JSON.stringify({ type: 'response.failed', response }) + '\n\n', {
                headers,
              })
            : Response.json(response, { headers, status: kind === 'http' ? 503 : 200 });
        },
      },
      'gw',
    )(models);
    const result = await provider.transport(query, kind === 'stream' ? async () => {} : undefined);
    expect(result).toMatchObject({ status: 'unavailable', tokens: kind === 'partial' ? 12 : 15 });
    expect(result.cost).toBe(kind === 'free' ? 0 : kind === 'http' ? undefined : 0.02);
    expect(getLog.mock.calls).toEqual(kind === 'free' ? [] : [[kind]]);
  },
);

it('resets a relative deadline per connection, not per generation', async () => {
  const run = vi.fn().mockResolvedValue({ usage: { total_tokens: 1 } });
  const connect = workersProvider({ run }, 'gw', { deadlineMs: 5000 });
  expect(() => workersProvider({ run }, 'gw', { deadlineMs: -1 })).toThrow();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10000);
  try {
    const old = connect(models);
    clock.mockReturnValue(16000);
    await old.transport(query);
    expect(run).not.toHaveBeenCalled();
    await connect(models).transport(query);
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]![2].gateway.requestTimeoutMs).toBe(5000);
  } finally {
    clock.mockRestore();
  }
});
