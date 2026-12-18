// Low-level contract cases supply raw model sessions or malformed settings.
import { bindAgent } from '../dist/agent/conversation.js';
import { checkKeys, snapshotOptions } from '../dist/agent/admission.js';
import { sharedSettings } from '../dist/agent/settings.js';
import { allowanceOptions } from '../dist/agent/request.js';
import { checkLimitPlacement, validateLimits } from '../dist/usage/invocation.js';
import { memoryBudgetStore } from '../dist/usage/budget-store.js';
import { toolAvailability } from '../dist/tools/access.js';
import { needsOwner } from '../dist/tools/collection.js';
import { resolveStorage } from '../dist/conversation/store.js';
import { stateStore } from '../dist/conversation/thread-store.js';
import { executionFor } from '../dist/agent/interrupt.js';
import { directAssistant, isDirect } from '../dist/agent/direct.js';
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
const registrationKeys = [
  ...sharedSettings,
  'limits',
  'execution',
  'onEvent',
  'auth',
  'tools',
  'model',
  ...connectionKeys,
];

export function createAgent(options) {
  checkLimitPlacement(options);
  checkKeys(options, registrationKeys, 'agent');
  const { onEvent, limits, execution, ...config } = snapshotOptions(options, registrationKeys);
  if ('auth' in config || config.threads !== undefined) throw new TypeError('Invalid agent auth or threads');
  const ceilings = validateLimits(limits);
  const tools = config.tools ?? {};
  const availableTools = toolAvailability(tools);
  const storage = config.storage === undefined ? undefined : resolveStorage(config.storage);
  if (storage) config.storage = storage;
  if (config.budget && typeof config.budget === 'object') {
    checkLimitPlacement(config.budget, 'budget');
    if ('scope' in config.budget) throw new TypeError('Use budget.accountId');
    if (!('reserve' in config.budget)) config.budget = allowanceOptions(config.budget);
  }
  const runtime = isDirect(config) ? directAssistant(config) : managedRuntime(config);
  const store = storage?.conversations && stateStore(storage.conversations);
  const services = executionFor(execution, runtime, store, config.budget);
  if (services?.checkpoints && config.budget && 'reserve' in config.budget)
    throw new TypeError('Checkpoints require an identifiable token allowance');
  return bindAgent(runtime, {
    accounts: memoryBudgetStore(),
    eligible: false,
    delegates: false,
    requiresScope: !!storage?.conversations || needsOwner(tools),
    storage,
    budget: config.budget,
    onEvent,
    limits: ceilings,
    execution: services,
    availableTools,
    reservationExecution: services?.interrupts ? budget => executionFor(execution, runtime, store, budget) : undefined,
  });
}
