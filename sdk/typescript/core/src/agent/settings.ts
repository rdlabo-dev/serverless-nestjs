export const sharedSettings = [
  'instructions',
  'threads',
  'storage',
  'budget',
  'rates',
  'maxSteps',
  'maxTurnTokens',
  'modelInputBytes',
  'maxToolOutputBytes',
] as const;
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
] as const;
// Snapshot once before either transport destructures options. Include class
// accessors for supported settings and preserve unknown own fields for validation.
export const registrationKeys = [
  ...sharedSettings,
  'limits',
  'execution',
  'onEvent',
  'auth',
  'tools',
  'model',
  ...connectionKeys,
] as const;
