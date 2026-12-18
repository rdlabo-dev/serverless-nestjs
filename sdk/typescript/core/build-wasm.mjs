import { readFileSync, writeFileSync } from 'node:fs';

// A single synchronous ESM bundle also works in NestJS and serverless builds.
// Workers import the same bytes as a precompiled module via the workerd condition.
const bytes = readFileSync(new URL('turn.wasm', import.meta.url));
writeFileSync(
  new URL('dist/embedded.js', import.meta.url),
  `let module;
export default function compiled() {
  return module ??= new WebAssembly.Module(Uint8Array.from(atob('${bytes.toString('base64')}'), c => c.charCodeAt(0)));
}
`,
);
