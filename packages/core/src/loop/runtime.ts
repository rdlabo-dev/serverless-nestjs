import { runtime } from '../wasm.js';

export { runtime };
export const binding = Symbol('turn runtime');
export type Binding = { [binding]: ReturnType<typeof runtime> };
