// Low-level contract cases supply raw model sessions or malformed settings.
import { agentFactory } from '../dist/agent/create.js';
import { directAssistant, isDirect } from '../dist/agent/direct.js';
import { managedRuntime } from '../dist/providers/ai-sdk/managed.js';

export const createAgent = agentFactory(config =>
  isDirect(config) ? directAssistant(config) : managedRuntime(config),
);
