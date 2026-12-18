import { checkOrchestration } from './admission.js';
import type { NoTopLevelLimits } from '../usage/invocation.js';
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
// Snapshot once before either transport destructures options. Include class
// accessors for supported settings and preserve unknown own fields for validation.
export const registrationKeys = [
  ...sharedSettings,
  'limits',
  'execution',
  'onEvent',
  'timeZone',
  'auth',
  'provider',
  'reviewer',
  'models',
  'tools',
  'jev',
  'system',
  'contextBytes',
  'recall',
  'sdkTools',
  'model',
  'infer',
] as const;

type StartupKey = Exclude<(typeof registrationKeys)[number], 'budget' | 'limits' | keyof NoTopLevelLimits>;
export type NoStartupOptions = { [K in StartupKey]?: never };

export function checkNoStartupOptions(options: object) {
  checkOrchestration(options);
  for (const key of registrationKeys) {
    if (key !== 'budget' && key !== 'limits' && key in options)
      throw new TypeError('Configure ' + key + ' on createAgent');
  }
}
