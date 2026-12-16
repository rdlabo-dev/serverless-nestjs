import type { Runtime } from "./abi.js";
import source from '#turn-wasm';

export const binding = Symbol('turn runtime');

export type Binding = { [binding]: ReturnType<typeof runtime> };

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
