import { agentError } from '../transport/errors.js';
import type { RequestContext } from '../types/request.js';

/** Load evidence only with authorized services. Never include the loader in the plan. */
export async function resolveSelection<C extends object>(
  selection: RequestContext<C, object>['selection'],
  context: C | null,
) {
  if (selection === undefined) return;
  const kind = selection?.kind;
  if (typeof kind !== 'string' || !kind.trim()) throw new TypeError('Expected a selection kind');
  const { load } = selection;
  if (load === undefined) return { kind };
  if (!context) return agentError('forbidden');
  const data = await load.call(selection, context);
  if (!data || typeof data !== 'object') return agentError('forbidden');
  return { kind, data };
}
