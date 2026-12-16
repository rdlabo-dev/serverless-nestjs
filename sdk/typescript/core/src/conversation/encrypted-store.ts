import { validateSnapshot } from '../context/snapshot.js';
import type { ConversationStore } from './store.js';
import type { Conversation } from '../context/conversation.js';

// Key custody and authorization remain with the host. The authenticated
// scope prevents ciphertext from being moved to a different conversation.
export function encryptedConversation(options: {
  /** Authenticated conversation key — binds ciphertext to this scope. */
  scope: string;
  /** Absolute Unix milliseconds for the entire encrypted conversation. */
  expiresAt?: number;
  /** AES-GCM key; custody stays with the host. */
  key: CryptoKey;
  /** Read the stored ciphertext. */
  load(): Promise<Uint8Array | undefined>;
  /** Persist the ciphertext. */
  save(bytes: Uint8Array): Promise<void>;
}): ConversationStore {
  if (!options.scope.trim()) throw new TypeError('Conversation scope required');
  const expiresAt = options.expiresAt;
  if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt < 0))
    throw new RangeError('Invalid conversation deadline');
  const additionalData = new TextEncoder().encode(
    JSON.stringify(['conversation-v1', options.scope, ...(expiresAt === undefined ? [] : [expiresAt])]),
  );
  return {
    async load() {
      if (expiresAt !== undefined && Date.now() >= expiresAt) return;
      const bytes = await options.load();
      if (!bytes) return;
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData },
        options.key,
        bytes.slice(12),
      );
      const state = JSON.parse(new TextDecoder().decode(plain)) as Conversation;
      if (!Array.isArray(state?.history?.messages) || !Array.isArray(state?.recent))
        throw new TypeError('Invalid conversation');
      if (expiresAt !== undefined && Date.now() >= expiresAt) return;
      return validateSnapshot({ schemaVersion: 1, state });
    },
    async save(state) {
      if (expiresAt !== undefined && Date.now() >= expiresAt) throw new RangeError('Expired conversation');
      state = validateSnapshot({ schemaVersion: 1, state: structuredClone(state) });
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData },
        options.key,
        new TextEncoder().encode(JSON.stringify(state)),
      );
      const bytes = new Uint8Array(12 + body.byteLength);
      bytes.set(iv);
      bytes.set(new Uint8Array(body), 12);
      await options.save(bytes);
    },
  };
}
