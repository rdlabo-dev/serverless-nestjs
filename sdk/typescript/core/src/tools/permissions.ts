import { ownedCatalog, type CatalogOptions, type ScopedCatalog } from './collection.js';
import {
  type bind,
  type delegated,
  definitions,
  previewReadOf,
  previewPair,
  type PreviewPair,
  type PortableAction,
  type PortableRead,
  type ToolOperation,
} from './registry.js';
import { required, requirements } from './access.js';
import type { ToolPreview } from './preview.js';

interface Grants {
  readonly permissions: readonly [string, ...string[]];
}

type Registration<S> = Grants & {
  readonly scopes?: S;
  // Avoid contextually typing an inline tool's services as never.
  readonly tool: Pick<ToolOperation<object, false>, typeof bind | typeof delegated | typeof required>;
} & (
    | { readonly preview?: never }
    | { readonly tool: PortableAction<never>; readonly preview: Grants & { readonly scopes?: S } }
  );

export type ToolRegistration = Registration<never>;

type Registered<T> =
  T extends PortableRead<infer C, infer R, false, infer S, infer V>
    ? PortableRead<C, R, true, S, V>
    : T extends ToolOperation<infer C, false>
      ? ToolOperation<C, true>
      : never;

export type ToolCatalog<T extends Record<string, ToolRegistration>> = {
  readonly [K in keyof T]: Registered<T[K]['tool']>;
} & {
  readonly [
    K in keyof T as T[K] extends { preview: Grants } ? `preview_${K & string}` : never
  ]: T[K]['tool'] extends PortableAction<infer C> ? PortableRead<C, Omit<ToolPreview, 'revision'>, true> : never;
};

/** Register existing tools. A preview grant publishes a separate read under preview_<name>. */
export function createToolCatalog<const T extends Record<string, ToolRegistration>>(entries: T): ToolCatalog<T>;
export function createToolCatalog<const T extends Record<string, Registration<readonly string[]>>, C extends object>(
  entries: T & Record<keyof T, { tool: ToolOperation<C, false> }>,
  options: CatalogOptions<C>,
): ScopedCatalog<C>;
export function createToolCatalog<C extends object>(
  entries: Record<string, Registration<readonly string[]>>,
  options?: CatalogOptions<C>,
) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries))
    throw new TypeError('Expected a tool catalog keyed by name');
  const extra = (key: string) => key !== 'permissions' && !(options && key === 'scopes');
  const registrations = Object.entries(entries).flatMap(([name, entry]) => {
    if (!name.trim() || name === '__proto__' || !entry || typeof entry !== 'object')
      throw new TypeError('Invalid tool registration: ' + name);
    const { tool, permissions, scopes, preview } = entry;
    if (!definitions.has(tool) || tool[required] !== undefined)
      throw new TypeError('Register an unprotected tool() definition: ' + name);
    if (Object.keys(entry).some(key => key !== 'tool' && key !== 'preview' && extra(key)))
      throw new TypeError('Expected tool and permissions with optional preview policy: ' + name);
    const original = {
      name,
      tool,
      permissions: requirements(permissions),
      scopes,
      pair: undefined as PreviewPair | undefined,
    };
    if (!Object.hasOwn(entry, 'preview')) return [original];
    if (!preview || typeof preview !== 'object' || Array.isArray(preview) || Object.keys(preview).some(extra))
      throw new TypeError('Expected preview permissions: ' + name);
    const read = 'preview_' + name;
    if (Object.hasOwn(entries, read)) throw new TypeError('Preview name collision: ' + read);
    const pair = Object.freeze({
      read,
      action: name,
      confirmation: !!options || definitions.get(tool)?.approval === 'required',
    });
    return [
      {
        name: read,
        tool: previewReadOf(tool),
        permissions: requirements(preview.permissions),
        scopes: preview.scopes,
        pair,
      },
      { ...original, pair },
    ];
  });
  if (options) return ownedCatalog(registrations, options);
  return Object.freeze(
    Object.fromEntries(
      registrations.map(({ name, tool, permissions, pair }) => [
        name,
        Object.freeze({ ...tool, [required]: permissions, ...(pair && { [previewPair]: pair }) }),
      ]),
    ),
  );
}
