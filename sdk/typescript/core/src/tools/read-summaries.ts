import { record } from '../json.js';
import { publicOutput } from './registry.js';

type Read = { name: string; parameters: object };

// Catalog shape only. The reviewer budget applies later to the current offer.
export function hasMultipleReadsWithPublicOutput(reads: readonly Read[]) {
  return reads.length > 1 && reads.some(read => publicOutput in read);
}

function fields(schema: unknown) {
  if (!record(schema)) return;
  const shape = schema.type === 'array' ? schema.items : schema;
  if (record(shape) && record(shape.properties)) return Object.keys(shape.properties).join(', ');
}

// Only the current offer is eligible. Never include examples, defaults or records.
export function readSummaries(reads: readonly Read[]) {
  if (!hasMultipleReadsWithPublicOutput(reads)) return;
  const tools: string[] = [];
  let codeUnits = 0;
  for (const read of reads) {
    const output = publicOutput in read && fields(read[publicOutput]);
    const line = read.name + '(' + (fields(read.parameters) ?? '?') + ')' + (output ? ' -> ' + output : '');
    codeUnits += JSON.stringify(line).length + 1;
    if (codeUnits > 4096) return;
    tools.push(line);
  }
  return tools;
}
