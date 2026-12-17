import { record } from '../json.js';
import { publicOutput } from './registry.js';

type Read = { name: string; parameters: object };

export function hasReadSummaries(reads: readonly Read[]) {
  return reads.length > 1 && reads.some(read => publicOutput in read);
}

function fields(schema: unknown) {
  if (!record(schema)) return;
  const shape = schema.type === 'array' ? schema.items : schema;
  if (record(shape) && record(shape.properties)) return Object.keys(shape.properties).join(', ');
}

// Only the current offer is eligible. Never include examples, defaults or records.
export function readSummaries(reads: readonly Read[]) {
  if (!hasReadSummaries(reads)) return;
  const tools: string[] = [];
  let size = 0;
  for (const read of reads) {
    const output = publicOutput in read && fields(read[publicOutput]);
    const line = read.name + '(' + (fields(read.parameters) ?? '?') + ')' + (output ? ' -> ' + output : '');
    size += JSON.stringify(line).length + 1;
    if (size > 4096) return;
    tools.push(line);
  }
  return tools;
}
