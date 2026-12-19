import type { LanguageModel, ModelMessage, UserModelMessage } from 'ai';
import type { JevDecision, Tier } from '../../types/provider.js';
import type { InputPart, MediaInput } from '../../types/input.js';
import { InvalidAdmission, UnsupportedMedia } from '../../usage/limits.js';

// AI SDK 6 also forwards V2 provider warnings without normalizing them.
export function unsupported({ type }: { type: string }) {
  return type === 'unsupported' || type === 'unsupported-setting' || type === 'unsupported-tool';
}

interface MediaRule {
  readonly mediaTypes: readonly string[];
  readonly maxBytes: number;
}
export type MediaSupport = Readonly<Record<string, MediaRule>>;
export interface MediaReviewer extends MediaRule {
  /** Review the attached media before accepting the response. */
  readonly decide: JevDecision;
}

function accepts(rule: MediaRule) {
  const { maxBytes, mediaTypes } = rule;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Array.isArray(mediaTypes))
    throw new TypeError('Invalid media support');
  const types = new Set(mediaTypes);
  return ({ bytes, parts }: MediaInput) =>
    bytes <= maxBytes && parts.every(part => part.type === 'text' || types.has(part.mediaType));
}

export function mediaRouter(models: Record<Tier, LanguageModel>, support?: MediaSupport, reviewer?: MediaReviewer) {
  const rules = new Map(Object.entries(support ?? {}).map(([id, rule]) => [id, accepts(rule)]));
  const review = reviewer === undefined ? undefined : accepts(reviewer);
  const tiers: Tier[] = ['routine', 'reasoning', 'advanced'];
  const owners = new Map<string, string | undefined>();
  const catalog = tiers.map(tier => {
    const model = models[tier];
    const id = typeof model === 'string' ? model : model.modelId;
    const provider = typeof model === 'string' ? undefined : model.provider;
    if (rules.has(id) && owners.has(id) && owners.get(id) !== provider)
      throw new TypeError('Ambiguous attachment model ID');
    owners.set(id, provider);
    return { tier, rule: rules.get(id) };
  });
  return (input: MediaInput) => {
    if (review && (!review(input) || input.parts.some(part => part.type === 'file')))
      throw new UnsupportedMedia('The configured reviewer does not accept these attachments');
    const eligible = catalog.filter(({ rule }) => rule?.(input));
    if (!eligible.length) throw new UnsupportedMedia('No configured model accepts these attachments');
    return eligible.map(({ tier }) => tier);
  };
}

// Represent bytes the same way for prompt sizing and generation. JSON.stringify
// on a typed array would otherwise allocate a property for every byte.
function base64(data: Uint8Array) {
  const chunk = 3 * 8192;
  const encoded: string[] = [];
  for (let i = 0; i < data.length; i += chunk) encoded.push(btoa(String.fromCharCode(...data.subarray(i, i + chunk))));
  return encoded.join('');
}

export function mediaContent(parts: readonly InputPart[]) {
  return parts.map((part): Exclude<UserModelMessage['content'], string>[number] => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    // An SDK image part can silently override the admitted MIME by sniffing bytes.
    return { type: 'file', data: base64(part.data), mediaType: part.mediaType };
  });
}

// Only replace the current user message. Classification and history retain placeholders.
export function attach(messages: ModelMessage[], current: ModelMessage | undefined, media: MediaInput) {
  if (current?.role !== 'user' || !messages.includes(current)) throw new InvalidAdmission('Missing attachment target');
  const content = mediaContent(media.parts);
  const user: UserModelMessage = { role: 'user', content };
  return messages.map(message => (message === current ? user : message));
}
