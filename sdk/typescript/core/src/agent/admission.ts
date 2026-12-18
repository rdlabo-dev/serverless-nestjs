import { checkPlanLimits } from '../usage/invocation.js';
// Request admission must run after schema validation and before preparing a turn.
const policyKeys = ['guard', 'policies', 'onToolError'] as const;
const admissionKeys = ['allow', 'schema', 'transcript'] as const;
export type WithoutRequest = { [K in (typeof policyKeys)[number] | (typeof admissionKeys)[number]]?: never };

export function checkNoRequest(options: WithoutRequest) {
  if (policyKeys.some(key => options[key] !== undefined))
    throw new TypeError('Screen policies require a request schema');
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
export function checkHostAccess(options: object, allow?: 'permissions') {
  for (const key of accessKeys)
    if (key !== allow && key in options)
      throw new TypeError('Unsupported access option: ' + key + '. Authorize operations in the host.');
}

export function snapshotPlan<T extends object>(options: T) {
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
    'classification',
    'review',
    'visibleTurnIds',
    'maxAnswerLength',
    'modelHistory',
    'rates',
    'reasoningSignal',
    'hasPriorContext',
    'needsReasoning',
    'routes',
    'branches',
    'required',
    'directReads',
    'constraints',
    'dialogue',
    ...admissionKeys,
    ...policyKeys,
  ]);
}
