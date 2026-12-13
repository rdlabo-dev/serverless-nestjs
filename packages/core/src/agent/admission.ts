// Request admission must run after schema validation and before preparing a turn.
export interface WithoutRequest {
  allow?: never;
  schema?: never;
  guard?: never;
  policies?: never;
  onToolError?: never;
}

export function checkNoRequest(options: WithoutRequest) {
  if (options.guard !== undefined || options.policies !== undefined || options.onToolError !== undefined)
    throw new TypeError('Screen policies require a request schema');
  if (options.allow !== undefined || options.schema !== undefined)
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

export function snapshotPlan<T extends object>(options: T) {
  return snapshotOptions(options, [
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
    'instructions',
    'message',
    'context',
    'classification',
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
    'answerTools',
    'directReads',
    'constraints',
    'dialogue',
    'allow',
    'schema',
    'guard',
    'policies',
    'onToolError',
  ]);
}
