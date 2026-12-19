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
