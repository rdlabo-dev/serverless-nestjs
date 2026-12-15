import type { LanguageModel, ModelMessage, UserModelMessage } from 'ai';
import type { MediaInput } from '../../agent/input.js';
import type { Tier } from '../../routing/route-model.js';
import { InvalidAdmission } from '../../usage/limits.js';

export type MediaSupport = Readonly<Record<string, {
  readonly mediaTypes: readonly string[];
  readonly maxBytes: number;
}>>;

export function mediaRouter(models: Record<Tier, LanguageModel>, support?: MediaSupport) {
  const rules = new Map(Object.entries(support ?? {}).map(([id, rule]) => {
    if (!Number.isSafeInteger(rule.maxBytes) || rule.maxBytes < 1 || !Array.isArray(rule.mediaTypes))
      throw new TypeError('Invalid media support');
    return [id, { types: new Set(rule.mediaTypes), limit: rule.maxBytes }] as const;
  }));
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
  return ({ bytes, parts }: MediaInput) => {
    const eligible = catalog.filter(({ rule }) => rule && bytes <= rule.limit &&
      parts.every(part => part.type === 'text' || rule.types.has(part.mediaType)));
    if (!eligible.length) throw new InvalidAdmission('No configured model accepts these attachments');
    return eligible.map(({ tier }) => tier);
  };
}

// Represent bytes the same way for prompt sizing and generation. JSON.stringify
// on a typed array would otherwise allocate a property for every byte.
function base64(data: Uint8Array) {
  const chunk = 3 * 8192;
  const encoded: string[] = [];
  for (let i = 0; i < data.length; i += chunk)
    encoded.push(btoa(String.fromCharCode(...data.subarray(i, i + chunk))));
  return encoded.join('');
}

// Replace the current message only in the generation request. Never pass
// binary content through tool contexts, classification, review or storage.
export function attach(messages: ModelMessage[], current: ModelMessage | undefined, media: MediaInput) {
  if (current?.role !== 'user' || !messages.includes(current)) throw new InvalidAdmission('Missing attachment target');
  const content: UserModelMessage['content'] = media.parts.map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    // An SDK image part can silently override the admitted MIME by sniffing bytes.
    return { type: 'file', data: base64(part.data), mediaType: part.mediaType };
  });
  const user: UserModelMessage = { role: 'user', content };
  return messages.map(message => message === current ? user : message);
}
