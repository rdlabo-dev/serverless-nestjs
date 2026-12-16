import { runtime } from '../loop/runtime.js';
import { canonicalJson } from '../tools/arguments.js';
import type { ToolPreview } from '../tools/preview.js';

export function previewMatches(saved: ToolPreview, current: ToolPreview) {
  const { core, id } = runtime();
  return !!core.preview_matches(id(canonicalJson(saved)), id(canonicalJson(current)));
}
