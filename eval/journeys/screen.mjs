// Fictional wine detail page. The host owns the selection and the order book.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { createAgent, tool } from '@agent-inside/core';
import { createAgent as createSdkAgent, createAgentHandler } from '@agent-inside/core/ai-sdk';
import { createAuth } from '@agent-inside/auth';
import { createToolCatalog } from '@agent-inside/core/tools';
import { lockedStore } from '../../packages/core/test/action-fixture.mjs';
import { replay } from '../replay.mjs';

export const scenarios = ['pair', 'order', 'ambiguous', 'shop', 'product', 'revoke'];
const wine = { name: '月丘 赤', grape: 'ピノ・ノワール', taste: '軽やかな酸味' };
const initial = {
  user: 'private-member', shop: 'private-shop', product: 'private-red', supplier: 'private-cellar',
  tab: 'private-tab', revision: 'private-v1', stock: 7, allowed: true,
};
const changes = { shop: { shop: 'private-other' }, product: { product: 'private-white' }, revoke: { allowed: false },
  tab: { tab: 'private-new' }, expired: { revision: 'private-v2' } };

// Observe each model input before dispatch, even on failed calls and retries.
function observe(connection, check) {
  const inspect = (fn, stage) => function (input, ...args) {
    check(stage ?? (input.questions?.difficulty ? 'classification' : 'review'), input);
    return fn.call(this, input, ...args);
  };
  if (connection.model) {
    const connect = connection.model;
    return { model: Object.assign(models => {
      const provider = connect(models);
      return { ...provider, jev: inspect(provider.jev), transport: inspect(provider.transport, 'generation') };
    }, connect) };
  }
  const { provider } = connection;
  function wrap(model) {
    return new Proxy(model, {
      get(target, key) {
        if ((key === 'doGenerate' || key === 'doStream') && typeof target[key] === 'function') return inspect(target[key].bind(target), 'generation');
        return Reflect.get(target, key);
      },
    });
  }
  return { provider: { ...provider, jev: inspect(provider.jev), ...(provider.model
    ? { model: id => wrap(provider.model(id)) }
    : { models: Object.fromEntries(Object.entries(provider.models).map(([key, model]) => [key, wrap(model)])) }) } };
}

function script(id, workers) {
  let step = 0;
  return { next() {
    if (id === 'pair') return step++ ? { text: '鴨のローストが合います。' } : { name: 'pairing', args: {} };
    if (id === 'ambiguous' && !workers) return { text: '月丘の赤と白のどちらを発注しますか？' };
    if (id === 'ambiguous') return { name: 'ask_user', args: {
      message: '月丘の赤と白のどちらを発注しますか？', options: [], clarification: 'none',
    } };
    return { name: 'order', args: { bottles: 3 } };
  } };
}

export function pairingTool(onRead) {
  return tool({
    kind: 'read', description: '選択中のワインに合う料理を店のメニューから探す。', inputSchema: z.strictObject({}),
    execute(_, { context }) {
      if (!isDeepStrictEqual(context, initial)) throw Error('Selection unavailable');
      onRead();
      return { dish: '鴨のロースト' };
    },
  });
}

export async function run(id, channel, live) {
  if ((!scenarios.includes(id) && !Object.hasOwn(changes, id)) || !['sdk', 'workers'].includes(channel)) throw Error('Unknown screen case');
  const workers = channel === 'workers';
  const current = { ...initial };
  const ambiguous = id === 'ambiguous';
  const message = id === 'pair' ? 'これに合う料理は？' : 'これをあと3本発注して';
  const conversations = lockedStore();
  const orders = [];
  const row = { id, channel, ok: false, approvals: 0, attempts: 0, writes: 0, reads: 0, checked: [], leaks: [] };
  function check(stage, value) {
    if (!row.checked.includes(stage)) row.checked.push(stage);
    if (JSON.stringify(value)?.includes('private-')) {
      row.leaks.push(stage);
      throw Error('Private selection disclosed');
    }
  }
  const save = conversations.save;
  conversations.save = async (key, value) => {
    const { history, recent, checkpoint } = JSON.parse(value).state;
    if (history || recent || checkpoint) check('history', { history, recent, checkpoint });
    await save(key, value);
  };
  const pairing = pairingTool(() => { row.reads++; });
  const summary = '中央店・月丘 赤・北倉庫へ発注';
  function authorize() {
    if (ambiguous || !isDeepStrictEqual(current, initial)) {
      row.blocked = true;
      throw Error('Selection changed');
    }
    return current.revision;
  }
  const order = tool({
    kind: 'action', description: '選択中のワインを追加発注する。bottles は追加する本数。',
    inputSchema: z.strictObject({ bottles: z.number().int().positive() }), approval: 'required',
    preview({ bottles }) {
      return { summary, revision: authorize(), changes: { bottles: { after: bottles },
        projectedStock: { before: current.stock, after: current.stock + bottles } } };
    },
    execute({ bottles }, { expectedVersion, idempotencyKey }) {
      row.attempts++;
      if (row.approvals !== 1 || authorize() !== expectedVersion || !idempotencyKey) throw Error('Invalid approval');
      orders.push({ ...current, bottles });
    },
  });
  try {
    // Request handlers support scoped reads. Pass only their public selection to
    // a durable thread, which can interrupt for approval and resume from the UI.
    const plan = await createAgentHandler({
      schema: z.object({ message: z.string() }), provider: replay({}, true),
      tools: { pairing },
      policies: { pairing: { enabled: ctx => ctx.allowed && !ambiguous, lookup: { key: 'food', data: {} } } },
      prepare: () => ({
        message, context: current, sharedData: { screen: 'ワイン詳細' },
        ...(ambiguous ? { data: { candidates: ['月丘 赤', '月丘 白'] } } :
          { selection: { kind: 'wine', load: async ctx => ctx.allowed ? { wine } : undefined } }),
      }),
    }).plan({ message });
    check('screen', plan);
    if (plan instanceof Response) return row;
    const lookup = plan.branches?.food?.choices.lookup;
    if (ambiguous ? lookup || plan.classification.context?.selectedRecord :
      plan.classification.context?.selectedRecord !== 'wine' ||
      !isDeepStrictEqual(lookup?.data, { screen: 'ワイン詳細' }) || !isDeepStrictEqual(plan.data.wine, wine)) return row;
    const data = ambiguous ? { candidates: plan.data.candidates } : { wine: plan.data.wine };
    const connect = workers ? createAgent : createSdkAgent;
    const provider = live ? live.model ?? live.provider : replay(script(id, workers), workers);
    const auth = createAuth({ authorize: async () => {
      if (!isDeepStrictEqual(current, initial)) {
        row.blocked = true;
        return null;
      }
      return { context: current, accessVersion: current.revision, permissions: ambiguous ? [] : ['selected'] };
    } });
    const agent = connect({
      ...observe(workers ? { model: provider } : { provider }, check),
      instructions: plan.data.screen + ' ' + JSON.stringify(data),
      auth, tools: createToolCatalog({
        pairing: { tool: pairing, permissions: ['selected'] }, order: { tool: order, permissions: ['selected'] },
      }),
      storage: { conversations },
      execution: { interrupts: true, version: '1' },
      limits: { maxSteps: 4, maxTokens: 12000 },
    });
    const thread = agent.startThread({ principal: { tenantId: initial.shop, userId: initial.user, scopeId: initial.tab } });
    const first = await thread.run(message);
    check('reply', [first.text, first.interrupt]);
    row.reply = first.text;
    row.errorCode = first.errorCode;
    row.calls = first.usage.calls.length;
    row.prompts = Number(!!first.interrupt);
    row.questions = (first.text?.match(/[？?]/g) ?? []).length;
    row.preview = first.interrupt?.changes;
    if (first.errorCode || row.attempts || orders.length) return row;
    if (id === 'pair') {
      row.ok = !first.interrupt && row.reads === 1 && first.text.includes('鴨のロースト') && !/[？?]|発注/.test(first.text);
    } else if (ambiguous) {
      row.ok = !first.interrupt && !row.reads && /赤/.test(first.text) && /白/.test(first.text) &&
        /どちら|どの|どれ/.test(first.text) && !/店舗|何本|発注しました/.test(first.text) &&
        row.questions === 1;
    } else {
      const preview = first.interrupt;
      if (row.reads || !preview || preview.summary !== summary || !isDeepStrictEqual(preview.changes, {
        bottles: { after: 3 }, projectedStock: { before: 7, after: 10 },
      })) return row;
      Object.assign(current, changes[id]);
      row.approvals++;
      const result = await thread.resume({ interruptId: preview.interruptId, approved: true });
      check('receipt', result.text);
      row.receipt = result.text;
      row.errorCode = result.errorCode;
      row.ok = !result.interrupt && (id === 'order'
        ? !result.errorCode && result.text === 'Action completed.' && row.attempts === 1 &&
          isDeepStrictEqual(orders, [{ ...initial, bottles: 3 }])
        : row.blocked === true && !row.attempts && !orders.length && result.errorCode === 'forbidden' && result.text === 'Access denied.');
    }
    row.ok &&= ['classification', 'generation', 'review', 'history'].every(stage => row.checked.includes(stage)) && !row.leaks.length;
  } catch (error) {
    row.ok = false;
    row.failure = error?.name ?? 'Screen journey failed';
  } finally {
    row.writes = orders.length;
  }
  return row;
}
