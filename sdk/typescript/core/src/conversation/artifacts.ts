import { start } from '../agent/input.js';
import type { MediaInput } from '../types/input.js';

import type { AttachmentRef } from './thread-state.js';
import type { ArtifactStore } from './store.js';

async function hash(data: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Include order, text and declared MIME. The store receives a separate copy.
async function fingerprint(media: MediaInput) {
  const manifest = await Promise.all(
    media.parts.map(async part =>
      part.type === 'text'
        ? [part.type, part.text]
        : [part.type, part.mediaType, await hash(new Uint8Array(part.data))],
    ),
  );
  return hash(new TextEncoder().encode(JSON.stringify(manifest)));
}

export async function persistInput(store: ArtifactStore, scope: string, media: MediaInput, expiresAt: number) {
  const id = crypto.randomUUID();
  const digest = await fingerprint(media);
  await store.put(JSON.stringify([scope, id]), structuredClone(media.parts), expiresAt);
  return { id, digest, expiresAt };
}

export async function restoreInput(store: ArtifactStore, scope: string, ref: AttachmentRef, message: string) {
  if (ref.expiresAt <= Date.now()) return;
  const content = await store.get(JSON.stringify([scope, ref.id]));
  if (!content) return;
  const { media, input } = start({ content });
  if (!media || (await fingerprint(media)) !== ref.digest || ref.expiresAt <= Date.now()) return;
  // Steering extends the original text while leaving the approved bytes unchanged.
  if (message !== input) {
    if (!message.startsWith(input + '\n')) return;
    media.parts.push({ type: 'text', text: message.slice(input.length + 1) });
  }
  return media;
}
