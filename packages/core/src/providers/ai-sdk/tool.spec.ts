import { tool } from 'ai';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { registerTools } from './registry.js';
import { normalizeTools } from './catalog.js';
import { fromAiSdkTool } from './tool.js';

const schema = z.object({ q: z.string(), limit: z.number().int().optional() });

it('fromAiSdkTool bridges an executable AI SDK tool to the same contract', async () => {
  const run = vi.fn(async ({ q }: { q: string }) => `sdk:${q}`);
  const def = await fromAiSdkTool('lookup', tool({ inputSchema: schema, execute: run }));

  expect(def.name).toBe('lookup');
  expect(await def.execute({ name: 'lookup', args: { q: 'b' } }, { messages: [] })).toBe('sdk:b');
  expect(await def.execute({ name: 'lookup', args: { q: 2 } }, { messages: [] })).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(1);
});

it('fromAiSdkTool consumes an async-iterable result to its final value', async () => {
  async function* stream() {
    yield 'partial';
    yield 'final';
  }
  const def = await fromAiSdkTool('gen', tool({ inputSchema: schema, execute: () => stream() }));
  expect(await def.execute({ name: 'gen', args: { q: 'c' } }, { messages: [] })).toBe('final');
});

it('fromAiSdkTool refuses tools without execution or with an approval flow', async () => {
  await expect(fromAiSdkTool('noexec', tool({ inputSchema: schema }))).rejects.toThrow('executable');
  await expect(
    fromAiSdkTool('gated', tool({ inputSchema: schema, execute: async () => 'x', needsApproval: true })),
  ).rejects.toThrow('executable');
});

it('keeps SDK 6 provider tools on the provider side even when executable', async () => {
  const search = tool({
    type: 'provider',
    id: 'sample.search',
    args: {},
    inputSchema: schema,
    execute: async () => 'result',
  });
  const { sdkTools, turnTools } = await normalizeTools({ search });
  expect(sdkTools.search).toMatchObject({ type: 'provider', id: 'sample.search', args: {} });
  expect(sdkTools.search).not.toHaveProperty('execute');
  expect(turnTools).toEqual([]);
  await expect(fromAiSdkTool('search', search)).rejects.toThrow('server tool');
});

it('offers strict defaulted fields in nested alternatives while retaining local defaults', async () => {
  const inputSchema = z.strictObject({
    scope: z.string().nullable().prefault(null),
    selection: z.strictObject({ active: z.boolean().prefault(false) }).nullable(),
  });
  const def = await fromAiSdkTool('read', tool({ inputSchema, execute: ({ selection }) => String(selection?.active) }));
  expect(def.strict).toBe(true);
  expect(def.parameters).toMatchObject({
    required: expect.arrayContaining(['scope', 'selection']),
    properties: { selection: { anyOf: expect.arrayContaining([expect.objectContaining({ required: ['active'] })]) } },
  });
  expect(await def.execute({ name: 'read', args: { selection: {} } }, { messages: [] })).toBe('false');
  const optional = await fromAiSdkTool('optional', tool({ inputSchema: schema, execute: () => '' }));
  expect(optional.strict).toBe(false);
});

it('offers the bound input schema without handing the SDK a validator or an executor', async () => {
  const inputSchema = z.strictObject({ q: z.string() }).transform(({ q }) => ({ label: q.toUpperCase() }));
  const local = tool({ description: 'Count', inputSchema, execute: async ({ label }) => label });
  const { sdkTools, turnTools } = await normalizeTools({ local });
  expect(sdkTools.local).not.toHaveProperty('execute');
  expect(sdkTools.local.inputSchema).toMatchObject({ jsonSchema: turnTools[0].parameters, validate: undefined });
  expect(sdkTools.local.strict).toBe(turnTools[0].strict);
});

it('rejects provider-side execution that requires SDK approval before offering it', async () => {
  const approve = vi.fn(async () => true);
  for (const needsApproval of [true, approve]) {
    const search = tool({
      type: 'provider',
      id: 'sample.search',
      args: {},
      inputSchema: schema,
      needsApproval,
    });
    expect(() => registerTools({ search })).toThrow(/provider tools requiring approval/i);
    await expect(normalizeTools({ search })).rejects.toThrow(/provider tools requiring approval/i);
  }
  expect(approve).not.toHaveBeenCalled();
});
