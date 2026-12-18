import { canonicalJson } from '../utils/json.js';
import { runtime } from '../wasm.js';
import type { ToolPreview } from '../tools/preview.js';

export function previewMatches(saved: ToolPreview, current: ToolPreview) {
  const { core, id } = runtime();
  return !!core.preview_matches(id(canonicalJson(saved)), id(canonicalJson(current)));
}
