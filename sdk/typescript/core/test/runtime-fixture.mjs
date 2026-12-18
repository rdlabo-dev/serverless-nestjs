// Low-level contract cases supply raw model sessions or malformed settings.
import { bindAgent } from '../dist/agent/conversation.js';
import { checkKeys, snapshotOptions } from '../dist/agent/admission.js';
import { checkLimitPlacement } from '../dist/usage/invocation.js';
import { memoryBudgetStore } from '../dist/usage/budget-store.js';
import { toolAvailability } from '../dist/tools/access.js';
import { resolveStorage } from '../dist/conversation/store.js';
import { stateStore } from '../dist/conversation/thread-store.js';
import { executionFor } from '../dist/agent/interrupt.js';
import { directAssistant, isDirect, modelSettings } from '../dist/agent/direct.js';
import { managedRuntime } from '../dist/providers/ai-sdk/managed.js';

const connectionKeys = [
  'provider',
  'models',
  'reviewer',
  'timeZone',
  'contextBytes',
  'recall',
  'system',
  'jev',
  'infer',
  'sdkTools',
];
// Snapshot once before either transport destructures options. Include class
// accessors for supported settings and preserve unknown own fields for validation.
const registrationKeys = [...modelSettings, 'storage', 'execution', 'auth', 'tools', 'model', ...connectionKeys];

export function createAgent(options) {
  checkLimitPlacement(options);
  checkKeys(options, registrationKeys, 'agent');
  const { execution, storage: rawStorage, ...config } = snapshotOptions(options, registrationKeys);
  if ('auth' in config) throw new TypeError('Invalid agent auth');
  const tools = config.tools ?? {};
  const availableTools = toolAvailability(tools);
  const storage = rawStorage === undefined ? undefined : resolveStorage(rawStorage);
  const managed = !isDirect(config);
  const runtime = !managed ? directAssistant(config) : managedRuntime(config);
  const store = storage?.conversations && stateStore(storage.conversations);
  const services = executionFor(execution, runtime, store);
  return bindAgent(runtime, {
    accounts: memoryBudgetStore(),
    managed,
    storage,
    execution: services,
    availableTools,
    reservationExecution: services?.interrupts ? budget => executionFor(execution, runtime, store, budget) : undefined,
  });
}
