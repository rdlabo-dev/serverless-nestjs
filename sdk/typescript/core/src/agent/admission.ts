// Include non-enumerable and inherited settings without evaluating accessors.
export function checkKeys(options: object, keys: readonly string[], target: string) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Expected ' + target + ' options');
  for (
    let current: object | null = options;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (current !== options && key === 'constructor') continue;
      if (!keys.includes(key)) throw new TypeError('Unsupported ' + target + ' setting: ' + key);
    }
  }
}

const admissionKeys = ['allow', 'schema', 'transcript'] as const;
export type WithoutRequest = {
  [K in (typeof admissionKeys)[number]]?: never;
};

export function checkNoRequest(options: object) {
  if (admissionKeys.some(key => key in options))
    throw new TypeError('Validate the request schema and authorize the caller in the host');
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
