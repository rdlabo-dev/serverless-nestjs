import { defineProvider } from '@agent-inside/core/provider';

export const provider = defineProvider({
  models: 'local',
  capabilities: { local: { tools: true, maxOutputTokens: true } },
  decide: async () => undefined,
  generate: async () => ({ status: 'unavailable', tokens: 0 }),
});
