import { createAgent } from '@agent-inside/core';
import { defineProvider } from '@agent-inside/core/provider';

export const provider = defineProvider({
  models: 'local',
  capabilities: { local: { tools: true, maxOutputTokens: true } },
  decide: async () => undefined,
  generate: async () => ({ status: 'unavailable', tokens: 0 }),
});

const model = defineProvider({
  models: 'local',
  capabilities: { local: { tools: true, maxOutputTokens: true } },
  generate: async () => ({ status: 'unavailable', tokens: 0 }),
});
export const reviewed = createAgent({ model, reviewer: provider });
