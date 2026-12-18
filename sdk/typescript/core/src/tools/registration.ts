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
import { scopes as scopeKey, requirements } from './access.js';
import type { ToolPreview } from './preview.js';
import type { Availability } from './contract.js';

type Registration<E> = {
  readonly scopes?: readonly string[];
  // Avoid contextually typing an inline tool's services as never.
  readonly tool: Pick<ToolOperation<object>, typeof bind | typeof delegated>;
} & (
  | { readonly preview?: never }
  | {
      readonly tool: PortableAction<never>;
      readonly preview: { readonly enabled: E; readonly scopes?: readonly string[] };
    }
);

export type ToolRegistration<C extends object = never> = Registration<Availability<C>>;

export type ToolCatalog<T extends Record<string, Registration<unknown>>> = {
  readonly [K in keyof T]: T[K]['tool'];
} & {
  readonly [
    K in keyof T as T[K] extends { preview: object } ? `preview_${K & string}` : never
  ]: T[K]['tool'] extends PortableAction<infer C> ? PortableRead<C, Omit<ToolPreview, 'revision'>> : never;
};

type CheckedEntries<U extends Record<string, ToolOperation<never>>> = {
  [K in keyof U]: { tool: U[K]; preview?: { enabled: Availability<U[K] extends ToolOperation<infer C> ? C : never> } };
};

/** Register existing tools. A preview grant publishes a separate read under preview_<name>. */
export function createToolCatalog<
  const T extends Record<string, Registration<unknown>>,
  U extends Record<string, ToolOperation<never>>,
>(entries: T & CheckedEntries<U>): ToolCatalog<T>;
export function createToolCatalog<
  const T extends Record<string, Registration<unknown>>,
  C extends object,
  U extends Record<string, ToolOperation<never>> = { [K in keyof T]: T[K]['tool'] },
>(
  entries: T & CheckedEntries<U> & Record<keyof T, { tool: ToolOperation<C> }>,
  options: CatalogOptions<C>,
): ScopedCatalog<C>;
export function createToolCatalog<C extends object>(
  entries: Record<string, ToolRegistration>,
  options?: CatalogOptions<C>,
) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries))
    throw new TypeError('Expected a tool catalog keyed by name');

  const registrations = Object.entries(entries).flatMap(([name, entry]) => {
    if (!name.trim() || name === '__proto__' || !entry || typeof entry !== 'object')
      throw new TypeError('Invalid tool registration: ' + name);
    const { tool, scopes, preview } = entry;
    if (!definitions.has(tool) || 'permissions' in entry || scopeKey in tool)
      throw new TypeError('Register an original tool() definition: ' + name);
    if (Object.keys(entry).some(key => key !== 'tool' && key !== 'preview' && key !== 'scopes'))
      throw new TypeError('Expected tool with optional preview policy: ' + name);
    const original = {
      name,
      tool,
      scopes,
      pair: undefined as PreviewPair | undefined,
    };
    if (!Object.hasOwn(entry, 'preview')) return [original];
    if (
      !preview ||
      typeof preview !== 'object' ||
      Array.isArray(preview) ||
      Object.keys(preview).some(key => key !== 'enabled' && key !== 'scopes') ||
      (typeof preview.enabled !== 'boolean' && typeof preview.enabled !== 'function')
    )
      throw new TypeError('Expected preview.enabled: ' + name);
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
        tool: previewReadOf(tool, preview.enabled),
        scopes: preview.scopes,
        pair,
      },
      { ...original, pair },
    ];
  });
  if (options) return ownedCatalog(registrations, options);
  return Object.freeze(
    Object.fromEntries(
      registrations.map(({ name, tool, scopes, pair }) => [
        name,
        Object.freeze({
          ...tool,
          ...(scopes !== undefined && { [scopeKey]: requirements(scopes) }),
          ...(pair && { [previewPair]: pair }),
        }),
      ]),
    ),
  );
}
