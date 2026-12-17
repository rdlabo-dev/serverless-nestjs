import { record } from '../json.js';
import { publicOutput } from './registry.js';

type Read = { name: string; parameters: object };

// Catalog shape only. The reviewer budget applies later to the current offer.
export function hasMultipleReadsWithPublicOutput(reads: readonly Read[]) {
  return reads.length > 1 && reads.some(read => publicOutput in read);
}

function fields(schema: unknown) {
  if (!record(schema)) return;
  const array = schema.type === 'array';
  const shape = array ? schema.items : schema;
  if (!record(shape)) return;
  if (record(shape.properties)) {
    const names = Object.keys(shape.properties).join(', ');
    return array ? '{ ' + names + ' }[]' : names;
  }
  if (typeof shape.type === 'string' && ['string', 'number', 'integer', 'boolean', 'null'].includes(shape.type))
    return shape.type + (array ? '[]' : '');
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
