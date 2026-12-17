// G is an evaluation-only view of E. Walk in each direction from the
// proposal independently. Turning at an ancestor would pull in siblings.
import assert from 'node:assert/strict';
import { runtime } from '../../sdk/typescript/core/dist/loop/runtime.js';
import { loadReadGraph } from '../../sdk/typescript/core/dist/tools/read-candidates.js';
import { publicOutput } from '../../sdk/typescript/core/dist/tools/registry.js';
import { catalog, summaries } from './review-context.mjs';

export function subset(entries, focus) {
  const start = entries.findIndex(t => t.name === focus);
  if (start < 0) return entries;
  const { core } = runtime();
  loadReadGraph(core, entries.map(({ name, parameters, outputSchema }) =>
    ({ name, parameters, [publicOutput]: outputSchema })));
  const parents = entries.map((_, i) => core.read_parent(i) - 1);
  const children = entries.map(() => []);
  parents.forEach((parent, child) => children[parent]?.push(child));
  const keep = new Set([start]);
  for (const i of keep) for (const child of children[i]) keep.add(child);
  for (let i = parents[start]; i >= 0 && !keep.has(i); i = parents[i]) keep.add(i);
  // No evidence of a relationship does not establish irrelevance.
  return keep.size === 1 ? entries : entries.filter((_, i) => keep.has(i));
}

if (import.meta.main) {
  for (const [size, scenario] of [[8, ''], [30, ''], [100, ''], [30, 'shared'], [100, 'shared']]) {
    const tools = catalog([], scenario, size);
    const names = Object.keys(tools);
    const summary = focus => summaries(tools, names, entries => subset(entries, focus)).E;
    const bytes = rows => Buffer.byteLength(JSON.stringify({ tools: rows }));
    const all = summary();
    assert.equal(all.length, size);
    const path = ['listGroups', 'listStores', 'listBottles', 'getBottle'];
    const readings = path.map(summary);
    const branches = scenario ? size : 8;
    assert.deepEqual(readings.map(rows => rows.length), [branches, branches, 4, 4]);
    assert.deepEqual(readings[2].map(row => row.split('(')[0]), path);
    assert.deepEqual(summary('listStaff').map(row => row.split('(')[0]),
      ['listGroups', 'listStores', 'listStaff', 'getStaffDetail']);
    if (!scenario && size > 8) assert.deepEqual(summary('report8'), all);
    const scoped = summaries(tools, names.filter(n => n !== 'listStores'), entries => subset(entries, 'listBottles')).E;
    assert.deepEqual(scoped.map(row => row.split('(')[0]), path.slice(2));
    console.log({ size, shared: !!scenario, E: bytes(all), G: readings.map(bytes), totalE: 5 * bytes(all),
      totalG: readings.reduce((sum, rows) => sum + bytes(rows), bytes(all)) });
  }
}
