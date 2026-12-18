import { policy } from '../wasm.js';
import { canonicalJson } from '../tools/arguments.js';
import type { ToolPreview } from '../tools/preview.js';

export function previewMatches(saved: ToolPreview, current: ToolPreview) {
  const first = canonicalJson(saved);
  const second = canonicalJson(current);
  return !!policy().preview_matches(1, first === second ? 1 : 2);
}
