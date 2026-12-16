// Node loads bytes from disk. Workers supply a compiled module at startup.
import { readFileSync } from 'node:fs';
import { initSync } from './dist/turn_probe.js';

initSync({ module: readFileSync(new URL('./dist/turn_probe_bg.wasm', import.meta.url)) });
export { direct } from './workers-binding.mjs';
