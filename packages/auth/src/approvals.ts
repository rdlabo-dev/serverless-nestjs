import { workspacePolicy } from './workspace-policy.js';
import type { PersonalToken } from './tokens.js';

export interface PendingAction {
  id: string;
  owner: string;
  audience: string;
  client: string;
  description: string;
  name: string;
  input: unknown;
  expiresAt: number;
  approved: boolean;
}

export type WorkspaceRecord =
  PersonalToken | PendingAction | { kind: 'issuance'; id: string; expiresAt: number };

/** Live records only. Conditional writes and deletes must be atomic on the primary. */
export interface WorkspaceStore {
  get(key: string): Promise<WorkspaceRecord | undefined>;
  list(owner: string): Promise<readonly WorkspaceRecord[]>;
  /** Insert if absent or expired. */
  insert(key: string, owner: string, value: WorkspaceRecord): Promise<boolean>;
  /** Compare the current record id and state. A stale approval cannot consume a replacement. */
  approve(owner: string, id: string): Promise<boolean>;
  /** Atomically delete only an unapproved action. */
  decline(owner: string, id: string): Promise<boolean>;
  remove(owner: string, id: string): Promise<boolean>;
}

export function tokenStore(store: WorkspaceStore) {
  return {
    async get(id: string) {
      const value = await store.get('token:' + id);
      return value && 'principal' in value ? value : undefined;
    },
    async list({ userId }: { userId: string }) {
      return (await store.list(userId)).filter((item): item is PersonalToken => 'principal' in item);
    },
    async put(record: PersonalToken) {
      if (!(await store.insert('token:' + record.id, record.principal.userId, record)))
        throw new Error('Duplicate token');
    },
    async delete(id: string) {
      const value = await store.get('token:' + id);
      if (value && 'principal' in value) await store.remove(value.principal.userId, id);
    },
  };
}

export function actionInbox(
  store: WorkspaceStore,
  owner: string,
  audience: string,
  client: string,
  binding: string,
) {
  return async (name: string, input: unknown, description = name) => {
    const bytes = new TextEncoder().encode(
      JSON.stringify([owner, binding, name, input], (_, value) => {
        if (typeof value === 'number' && !Number.isFinite(value))
          throw new TypeError('Expected finite action input');
        return value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value;
      }),
    );
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const key =
      'action:' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    const current = await store.get(key);
    if (current && !('approved' in current)) throw new Error('Invalid approval record');
    if (!current || current.expiresAt <= Date.now()) {
      const created = await store.insert(key, owner, {
        id: crypto.randomUUID(),
        owner,
        audience,
        client,
        description,
        name,
        input,
        expiresAt: Date.now() + workspacePolicy.approvalMinutes * 60000,
        approved: false,
      });
      if (!created) {
        const winner = await store.get(key);
        if (
          !winner ||
          !('approved' in winner) ||
          winner.owner !== owner ||
          winner.audience !== audience ||
          winner.expiresAt <= Date.now()
        )
          throw new Error('Could not persist approval request');
      }
      return;
    }
    if (
      'approved' in current &&
      current.approved &&
      current.owner === owner &&
      current.expiresAt > Date.now() &&
      (await store.remove(owner, current.id))
    )
      return current.id;
  };
}
