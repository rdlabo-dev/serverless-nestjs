import { ownedCatalog, type CatalogOptions, type ScopedCatalog } from './collection.js';
import { type bind, type delegated, definitions, required, requirements, type PortableRead, type ToolOperation } from './registry.js';

export interface ToolRegistration {
  // Avoid contextually typing an inline tool's services as never.
  readonly tool: Pick<ToolOperation<object, false>, typeof bind | typeof delegated | typeof required>;
  readonly permissions: readonly [string, ...string[]];
}

type Registered<T> = T extends PortableRead<infer C, infer R, false, infer S, infer V>
  ? PortableRead<C, R, true, S, V>
  : T extends ToolOperation<infer C, false> ? ToolOperation<C, true> : never;

export type ToolCatalog<T extends Record<string, ToolRegistration>> = {
  readonly [K in keyof T]: Registered<T[K]['tool']>;
};

/** Register existing tools. Each invocation requires all listed permissions. */
export function createToolCatalog<const T extends Record<string, ToolRegistration>>(entries: T & Record<keyof T, { scopes?: never } & ToolRegistration>): ToolCatalog<T>;
export function createToolCatalog<const T extends Record<string, ToolRegistration>, C extends object>(
  entries: T & Record<keyof T, { tool: ToolOperation<C, false>; scopes?: readonly string[] }>, options: CatalogOptions<C>,
): ScopedCatalog<C>;
export function createToolCatalog<T extends Record<string, ToolRegistration>, C extends object>(
  entries: T & Record<string, ToolRegistration & { scopes?: readonly string[] }>, options?: CatalogOptions<C>,
) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries))
    throw new TypeError('Expected a tool catalog keyed by name');
  const registrations = Object.entries(entries).map(([name, entry]) => {
    if (!name.trim() || name === '__proto__' || !entry || typeof entry !== 'object')
      throw new TypeError('Invalid tool registration: ' + name);
    const { tool, permissions } = entry;
    if (!definitions.has(tool) || tool[required] !== undefined)
      throw new TypeError('Register an unprotected tool() definition: ' + name);
    if (Object.keys(entry).some(key => key !== 'tool' && key !== 'permissions' && !(options && key === 'scopes')))
      throw new TypeError('Expected only tool and permissions: ' + name);
    return { name, tool, permissions: requirements(permissions), scopes: entry.scopes };
  });
  if (options) return ownedCatalog(registrations, options);
  return Object.freeze(Object.fromEntries(registrations.map(({ name, tool, permissions }) =>
    [name, Object.freeze({ ...tool, [required]: permissions })],
  ))) as ToolCatalog<T>;
}
