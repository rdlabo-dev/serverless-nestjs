// Fixtures provide raw model connections. Registration and execution always use the public API.
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';

export function fixtureAgent({
  provider,
  tools,
  storage,
  execution,
  models,
  rates,
  modelHistory,
  modelInputBytes,
  ...rest
}) {
  const model =
    typeof provider === 'function'
      ? Object.assign(provider.bind(null), provider, models && { models })
      : provider && 'transport' in provider
        ? { ...provider, ...(models && { models }) }
        : aiSdk(provider, models);
  const agent = createAgent({ model: Object.assign(model, { rates, modelHistory, modelInputBytes }), tools, ...rest });
  return storage || execution ? agent.threads(storage, execution) : agent;
}
