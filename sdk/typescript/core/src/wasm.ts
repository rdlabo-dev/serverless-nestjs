import type { Runtime } from './loop/abi.js';
import source from '#turn-wasm';

export function runtime() {
  const module = typeof source === 'function' ? source() : source;
  const core = new WebAssembly.Instance(module).exports as unknown as Runtime;
  return { core, id: intern() };
}

function intern() {
  const ids = new Map<string, number>();
  return (signature: string) => {
    if (!ids.has(signature)) ids.set(signature, ids.size + 1);
    return ids.get(signature)!;
  };
}

// Only synchronous, stateless calculations share this instance. Stateful
// turns and page projections always get their own instance and signature IDs.
let shared: Runtime | undefined;
const encoder = new TextEncoder();
export function policy(input?: string) {
  const core = (shared ??= runtime().core);
  if (input !== undefined) {
    const bytes = encoder.encode(input);
    const offset = core.buffer(bytes.length);
    new Uint8Array(core.memory.buffer, offset, bytes.length).set(bytes);
  }
  return core;
}

const decoder = new TextDecoder();

// Rust can grow memory while computing a result. Read the current buffer after each call.
export function policyText(core: Runtime, length: number) {
  const offset = core.buffer(length);
  return decoder.decode(new Uint8Array(core.memory.buffer, offset, length));
}
