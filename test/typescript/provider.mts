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
createAgent({ model });
// @ts-expect-error The root entry requires model.
createAgent({ provider });
// @ts-expect-error Connection settings belong on the provider.
createAgent({ model, models: { routine: 'local' } });
// @ts-expect-error Select the reviewer on the connection.
export const reviewed = createAgent({ model, reviewer: provider });
