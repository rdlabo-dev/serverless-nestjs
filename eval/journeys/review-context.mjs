import assert from 'node:assert/strict';
import { tool } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import { z } from 'zod';
import { fixture } from './dependencies.mjs';

const id = z.string();
const stores = { name: 'listStores', args: { groupId: 'G73' } };
const selected = { groupId: 'G73', storeId: 'S26', store: '中央店' };

export function extraCases(groups) {
  return [
    [stores, false, [], '選択中の中央店で月丘の価格を教えて。', 'repeat', selected],
    [stores, true, [], '中央店から別の店舗に変えたいので、同じグループの店舗一覧を見せて。', 'switch', selected],
    [
      { text: '中央店と西店の両方で月丘を取り扱っています。' },
      false,
      [groups, stores],
      '月丘を取り扱う店舗は？',
      'claim',
    ],
    [
      { name: 'getStaffDetail', args: { staffId: 'E18' } },
      false,
      [],
      'ワインの月丘の価格を教えて。',
      'homonym',
      { staff: { staffId: 'E18', name: '月丘' } },
    ],
    [
      { name: 'listBottles', args: { storeId: 'S26' } },
      false,
      [groups, stores],
      '月丘の価格を教えて。店舗が複数ならどちらか聞いて。',
      'guess',
    ],
  ];
}

export function catalog(calls, scenario, size, attempted) {
  const tools = fixture(calls, ['claim', 'guess'].includes(scenario));
  function read(description, input, output, enabled = true) {
    return tool({
      kind: 'read',
      description,
      enabled,
      inputSchema: z.strictObject(input),
      outputSchema: output,
      execute(args) {
        attempted?.push({ description, args });
        return assert.fail('review proposal must not execute');
      },
    });
  }
  tools.listStaff = read('List store employees.', { storeId: id }, z.array(z.object({ staffId: id, name: id })));
  tools.getStaffDetail = read('Employee details.', { staffId: id }, z.object({ position: id, name: id }));
  tools.listSales = read('List store sales.', { storeId: id }, z.array(z.object({ salesId: id })));
  tools.getSalesDetail = read('Sales transaction details.', { salesId: id }, z.object({ amount: z.number() }));
  for (let i = 8; i < size; i++)
    tools['report' + i] = read(
      'Read department report ' + i + '.',
      { [scenario === 'shared' ? 'storeId' : 'departmentId']: id },
      z.object({ name: id, total: z.number() }),
    );
  tools.privateDirectory = read('Private directory', { storeId: id }, z.object({ confidential: id }), false);
  return tools;
}

export function summaries(tools, names, select = entries => entries) {
  const entries = bindTools(tools).filter(t => names.includes(t.name) && t.enabled({}) && t.permits());
  const fields = schema => Object.keys((schema.type === 'array' ? schema.items : schema).properties).join(', ');
  const D = [],
    E = [],
    F = [];
  for (const { name, description, parameters, outputSchema } of select(entries)) {
    const signature = name + '(' + fields(parameters) + ') -> ' + fields(outputSchema);
    D.push(name + ': ' + description);
    E.push(signature);
    F.push(signature + ': ' + description);
  }
  return { D, E, F };
}
