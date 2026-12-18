import { ToolKind } from '../../tools/define.js';
import { tool as sdkTool } from 'ai';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { tool } from '../../tools/registry.js';
import { registerTools } from './registry.js';
import { normalizeTools } from './catalog.js';

const schema = z.object({ q: z.string(), limit: z.number().int().optional() });

it('rejects SDK definitions even when wrapped, gated or lacking an executor', () => {
  const execute = vi.fn();
  for (const definition of [
    sdkTool({ inputSchema: schema }),
    sdkTool({ inputSchema: schema, execute }),
    sdkTool({ inputSchema: schema, execute, needsApproval: true }),
  ]) {
    // @ts-expect-error Raw SDK tools cannot execute in the application.
    expect(() => registerTools({ lookup: definition })).toThrow(/tool/i);
    // @ts-expect-error Retention cannot turn an SDK tool into a portable read.
    expect(() => registerTools({ lookup: { tool: definition } })).toThrow(/read|tool/i);
  }
  expect(execute).not.toHaveBeenCalled();
});

it('keeps hosted tools on the provider side even when executable', () => {
  const search = {
    type: 'provider' as const,
    id: 'sample.search' as const,
    args: {},
    inputSchema: schema,
    execute: async () => 'result',
    onInputStart: vi.fn(),
    onInputDelta: vi.fn(),
    onInputAvailable: vi.fn(),
  };
  const { catalog, hosted } = registerTools({ search });
  const { sdkTools, turnTools } = normalizeTools(catalog, hosted);
  expect(sdkTools.search).toMatchObject({ type: 'provider', id: 'sample.search', args: {} });
  for (const key of ['execute', 'onInputStart', 'onInputDelta', 'onInputAvailable'])
    expect(sdkTools.search).not.toHaveProperty(key);
  expect(turnTools).toEqual([]);
});

it('offers strict defaulted fields in nested alternatives while retaining local defaults', async () => {
  const inputSchema = z.strictObject({
    scope: z.string().nullable().prefault(null),
    selection: z.strictObject({ active: z.boolean().prefault(false) }).nullable(),
  });
  const { catalog } = registerTools({
    read: tool({
      kind: ToolKind.Read,
      description: 'Select',
      inputSchema,
      execute: ({ selection }) => String(selection?.active),
    }),
    optional: tool({ kind: ToolKind.Read, description: 'Search', inputSchema: schema, execute: () => '' }),
  });
  const {
    turnTools: [def, optional],
  } = normalizeTools(catalog);
  expect(def.strict).toBe(true);
  expect(def.parameters).toMatchObject({
    required: expect.arrayContaining(['scope', 'selection']),
    properties: {
      selection: { anyOf: expect.arrayContaining([expect.objectContaining({ required: ['active'] })]) },
    },
  });
  expect(await def.execute({ name: 'read', args: { selection: {} } }, { messages: [] })).toBe('false');
  expect(optional.strict).toBe(false);
});

it('offers the bound input schema without handing the SDK a validator or an executor', () => {
  const inputSchema = z.strictObject({ q: z.string() }).transform(({ q }) => ({ label: q.toUpperCase() }));
  const local = tool({
    kind: ToolKind.Read,
    description: 'Count',
    inputSchema,
    execute: async ({ label }) => label,
  });
  const { sdkTools, turnTools } = normalizeTools(registerTools({ local }).catalog);
  expect(sdkTools.local).not.toHaveProperty('execute');
  expect(sdkTools.local.inputSchema).toMatchObject({
    jsonSchema: turnTools[0].parameters,
    validate: undefined,
  });
  expect(sdkTools.local.strict).toBe(turnTools[0].strict);
});

it('rejects provider-side execution that requires SDK approval before offering it', () => {
  const approve = vi.fn(async () => true);
  for (const needsApproval of [true, approve]) {
    const search = {
      type: 'provider' as const,
      id: 'sample.search' as const,
      args: {},
      inputSchema: schema,
      needsApproval,
    };
    // @ts-expect-error The provider can execute before any local approval.
    expect(() => registerTools({ search })).toThrow(/provider tools requiring approval/i);
  }
  const inherited = Object.assign(Object.create({ needsApproval: approve }), {
    type: 'provider',
    id: 'sample.search',
    args: {},
    inputSchema: schema,
  });
  expect(() => registerTools({ search: inherited })).toThrow(/provider tools requiring approval/i);
  expect(approve).not.toHaveBeenCalled();
});
