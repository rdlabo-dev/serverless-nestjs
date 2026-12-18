import { record } from '../utils/json.js';
import { policy } from '../wasm.js';
import { publicOutput } from './registry.js';

type Read = { name: string; parameters: object };

// Catalog shape only. The reviewer budget applies later to the current offer.
export function hasMultipleReadsWithPublicOutput(reads: readonly Read[]) {
  return reads.length > 1 && reads.some(read => publicOutput in read);
}

function fields(schema: unknown) {
  if (record(schema) && record(schema.properties)) return Object.keys(schema.properties);
}

function outputShape(schema: unknown) {
  if (!record(schema)) return;
  const array = schema.type === 'array';
  const item = array ? schema.items : schema;
  return [fields(item) ?? (record(item) && typeof item.type === 'string' ? item.type : null), array];
}

const decoder = new TextDecoder();

// Only the current offer is eligible. Never include examples, defaults or records.
export function readSummaries(reads: readonly Read[]): string[] | undefined {
  if (!hasMultipleReadsWithPublicOutput(reads)) return;
  const facts = reads.map(read => [
    read.name,
    fields(read.parameters),
    publicOutput in read ? outputShape(read[publicOutput]) : null,
  ]);
  const core = policy(JSON.stringify(facts));
  const length = core.read_summaries();
  if (!length) return;
  const offset = core.buffer(length);
  return JSON.parse(decoder.decode(new Uint8Array(core.memory.buffer, offset, length)));
}
