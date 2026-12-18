import { checkPlanLimits } from '../usage/invocation.js';
// Request admission must run after schema validation and before preparing a turn.
export const retiredSettings = [
  'policies',
  'lookup',
  'guard',
  'onToolError',
  'readInstructions',
  'sharedData',
  'presentation',
] as const;

// Public agent registration never accepts a caller-supplied execution plan.
const orchestrationKeys = [
  'facts',
  'selection',
  'selected',
  'isolated',
  'constraints',
  'acknowledgement',
  'descriptions',
  'stepSchema',
  'directReads',
  'required',
  'answerTools',
  'routing',
  'classification',
  'hasPriorContext',
  'needsReasoning',
  'retryInstructions',
  'reasoningSignal',
  'branches',
  'routes',
  'topic',
  'shareEvents',
] as const;
export type NoOrchestration = { [K in (typeof orchestrationKeys)[number]]?: never };
export function checkOrchestration(input: object) {
  for (const key of orchestrationKeys) if (key in input) throw new TypeError('Unsupported agent setting: ' + key);
}

const admissionKeys = ['allow', 'schema', 'transcript'] as const;
export type WithoutRequest = {
  [K in (typeof retiredSettings)[number] | (typeof admissionKeys)[number]]?: never;
};

export function checkNoRequest(options: WithoutRequest) {
  for (const key of retiredSettings) if (key in options) throw new TypeError('Unsupported setting: ' + key);
  if (admissionKeys.some(key => options[key] !== undefined))
    throw new TypeError('Request admission requires a request schema and a screen or HTTP handler');
}

// Copy known options before destructuring so a class getter and a literal have
// the same effect. Never enumerate or invoke unrelated prototype members.
export function snapshotOptions<T extends object>(options: T, keys: readonly string[]): T {
  const snapshot = { ...options };
  for (const key of keys) {
    if (!Object.hasOwn(snapshot, key) && key in options) Reflect.set(snapshot, key, Reflect.get(options, key));
  }
  return snapshot;
}

// These entry points consume host-authorized operations. A misplaced policy
// must fail before a getter, tool factory or model sees the request.
const accessKeys = ['auth', 'principal', 'permissions', 'allowedTools', 'scope'] as const;
export type HostAuthorized = { [K in (typeof accessKeys)[number]]?: never };
export function checkHostAccess(options: object) {
  for (const key of accessKeys)
    if (key in options)
      throw new TypeError('Unsupported access option: ' + key + '. Authorize operations in the host.');
}

export function snapshotPlan<T extends object>(options: T) {
  for (const key of ['routes', 'branches', ...retiredSettings])
    if (key in options) throw new TypeError('Unsupported reply setting: ' + key);
  checkHostAccess(options);
  checkPlanLimits(options, true);
  return snapshotOptions(options, [
    'onEvent',
    'provider',
    'models',
    'tools',
    'storage',
    'budget',
    'maxTurnTokens',
    'maxSteps',
    'modelInputBytes',
    'maxToolOutputBytes',
    'memory',
    'threads',
    'compaction',
    'recentCount',
    'instructions',
    'message',
    'context',
    'review',
    'visibleTurnIds',
    'maxAnswerLength',
    'modelHistory',
    'rates',
    'hasPriorContext',
    'required',
    'directReads',
    'dialogue',
    ...admissionKeys,
  ]);
}
